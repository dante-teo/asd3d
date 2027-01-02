// SPDX-License-Identifier: GPL-3.0-or-later
// Headless Metal. One command buffer and one CPU/GPU hand-off per image.
// ARC ownership attaches resident resources to their evaluated mesh/image.
#include "lumi.hh"
#import <Metal/Metal.h>
#include <chrono>
#include <stdexcept>

namespace lumi {
namespace {
using Clock = std::chrono::steady_clock;
using Ms = std::chrono::duration<double, std::milli>;
using Buffer = id<MTLBuffer>;
using Texture = id<MTLTexture>;
using Pipeline = id<MTLRenderPipelineState>;
using Compute = id<MTLComputePipelineState>;
constexpr auto Depth = MTLPixelFormatDepth32Float;
constexpr auto Color = MTLPixelFormatRGBA16Float;
constexpr auto Info = MTLPixelFormatRG32Uint;
constexpr auto Reveal = MTLPixelFormatR16Float;

void check(bool ok, const char *operation, NSError *error = nil)
{
  if (!ok)
    throw std::runtime_error(
        std::string("Lumi Metal ") + operation +
        (error ? ": " + std::string(error.localizedDescription.UTF8String) : ""));
}
struct Geometry : Resident {
  Buffer vertices, indices, edges;
};
struct Bitmap : Resident {
  Texture image;
};

class Metal final : public Renderer {
  id<MTLDevice> device;
  id<MTLCommandQueue> queue;
  id<MTLLibrary> library;
  id<MTLDepthStencilState> write, test;
  Pipeline opaque, blend, caster;
  Compute resolve, filter, depth_copy, volume;
  Texture color, info, depth, shadow, accum, reveal, white;
  Buffer instances, intermediate, output, z;
  std::string hardware;

  Pipeline pipeline(bool transparent, bool shadow_only)
  {
    auto desc = [MTLRenderPipelineDescriptor new];
    desc.vertexFunction = [library
        newFunctionWithName:shadow_only ? @"shadow_vertex" : @"camera_vertex"];
    desc.depthAttachmentPixelFormat = Depth;
    if (!shadow_only) {
      desc.fragmentFunction = [library
          newFunctionWithName:transparent ? @"transparent" : @"solid"];
      auto lit = desc.colorAttachments[0], extra = desc.colorAttachments[1];
      lit.pixelFormat = Color;
      extra.pixelFormat = transparent ? Reveal : Info;
      if (transparent) {
        lit.blendingEnabled = extra.blendingEnabled = YES;
        lit.sourceRGBBlendFactor = lit.sourceAlphaBlendFactor = MTLBlendFactorOne;
        lit.destinationRGBBlendFactor = lit.destinationAlphaBlendFactor = MTLBlendFactorOne;
        extra.sourceRGBBlendFactor = MTLBlendFactorZero;
        extra.destinationRGBBlendFactor = MTLBlendFactorOneMinusSourceColor;
      }
    }
    NSError *error = nil;
    auto p = [device newRenderPipelineStateWithDescriptor:desc error:&error];
    check(p != nil, "render pipeline", error);
    return p;
  }

  Compute compute(NSString *name)
  {
    NSError *error = nil;
    auto f = [library newFunctionWithName:name];
    check(f != nil, "shader entry");
    auto p = [device newComputePipelineStateWithFunction:f error:&error];
    check(p != nil, "compute pipeline", error);
    return p;
  }

  void target(Texture __strong &t, MTLPixelFormat format, unsigned width, unsigned height)
  {
    if (t && t.width == width && t.height == height)
      return;
    auto desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:format
                                                                   width:width
                                                                  height:height
                                                               mipmapped:NO];
    desc.storageMode = MTLStorageModePrivate;
    desc.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;
    t = [device newTextureWithDescriptor:desc];
    check(t != nil, "render target allocation");
  }

  void allocate(Buffer __strong &b,
                size_t bytes,
                MTLResourceOptions options = MTLResourceStorageModeShared)
  {
    if (b && b.length >= bytes)
      return;
    b = [device newBufferWithLength:max(bytes, size_t(16)) options:options];
    check(b != nil, "frame buffer allocation");
  }

  template<class T> Buffer upload(const std::vector<T> &data)
  {
    auto b = [device newBufferWithBytes:data.data()
                                 length:sizeof(T) * data.size()
                                options:MTLResourceStorageModeShared];
    check(b != nil, "geometry upload");
    return b;
  }

  Geometry &geometry(Mesh &mesh, Stats &stats)
  {
    if (!mesh.resident) {
      auto g = std::make_unique<Geometry>();
      g->vertices = upload(mesh.vertices);
      g->indices = upload(mesh.indices);
      if (!mesh.edges.empty())
        g->edges = upload(mesh.edges);
      mesh.resident = std::move(g);
      // A session has one backend. Bounds and material groups remain on
      // the host, but the packed triangles now live in shared Metal buffers.
      std::vector<Vertex>().swap(mesh.vertices);
      std::vector<uint32_t>().swap(mesh.indices);
      std::vector<uint8_t>().swap(mesh.edges);
      ++stats.uploads;
    }
    return static_cast<Geometry &>(*mesh.resident);
  }

  Texture texture(const Image *image, Stats &stats)
  {
    if (!image)
      return white;
    if (!image->resident) {
      auto bitmap = std::make_unique<Bitmap>();
      auto format = image->data ? MTLPixelFormatRGBA8Unorm : MTLPixelFormatRGBA8Unorm_sRGB;
      auto desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:format
                                                                     width:image->width
                                                                    height:image->height
                                                                 mipmapped:NO];
      desc.storageMode = MTLStorageModeShared;
      desc.usage = MTLTextureUsageShaderRead;
      bitmap->image = [device newTextureWithDescriptor:desc];
      check(bitmap->image != nil, "image upload");
      [bitmap->image replaceRegion:MTLRegionMake2D(0, 0, image->width, image->height)
                       mipmapLevel:0
                         withBytes:image->rgba.data()
                       bytesPerRow:4 * image->width];
      image->resident = std::move(bitmap);
      ++stats.uploads;
    }
    return static_cast<Bitmap &>(*image->resident).image;
  }

  Texture density(const Grid &g, Stats &stats)
  {
    if (!g.resident) {
      auto bitmap = std::make_unique<Bitmap>();
      auto desc = [MTLTextureDescriptor new];
      desc.textureType = MTLTextureType3D;
      desc.pixelFormat = MTLPixelFormatR16Float;
      desc.width = g.width;
      desc.height = g.height;
      desc.depth = g.depth;
      desc.storageMode = MTLStorageModeShared;
      desc.usage = MTLTextureUsageShaderRead;
      bitmap->image = [device newTextureWithDescriptor:desc];
      check(bitmap->image != nil, "grid upload");
      [bitmap->image replaceRegion:MTLRegionMake3D(0, 0, 0, g.width, g.height, g.depth)
                       mipmapLevel:0
                             slice:0
                         withBytes:g.pixels.data()
                       bytesPerRow:g.width * 2
                     bytesPerImage:g.width * g.height * 2];
      g.resident = std::move(bitmap);
      ++stats.uploads;
    }
    return static_cast<Bitmap &>(*g.resident).image;
  }

  void draw(id<MTLCommandBuffer> cmd,
            const Frame &frame,
            bool transparent,
            bool shadow_only,
            Stats &stats)
  {
    const auto &u = frame.u;
    auto desc = [MTLRenderPassDescriptor renderPassDescriptor];
    desc.depthAttachment.texture = shadow_only ? shadow : depth;
    desc.depthAttachment.clearDepth = 0.0;
    desc.depthAttachment.loadAction = transparent ? MTLLoadActionLoad : MTLLoadActionClear;
    desc.depthAttachment.storeAction = MTLStoreActionStore;
    if (!shadow_only) {
      for (int i = 0; i < 2; ++i) {
        auto attachment = desc.colorAttachments[i];
        attachment.texture = transparent ? (i ? reveal : accum) : (i ? info : color);
        attachment.loadAction = MTLLoadActionClear;
        attachment.storeAction = MTLStoreActionStore;
        attachment.clearColor = MTLClearColorMake(transparent && i ? 1 : 0, 0, 0, 0);
      }
    }
    auto e = [cmd renderCommandEncoderWithDescriptor:desc];
    check(e != nil, "render encoder");
    [e setRenderPipelineState:shadow_only ? caster : transparent ? blend : opaque];
    [e setDepthStencilState:transparent ? test : write];
    [e setVertexBuffer:instances offset:0 atIndex:1];
    [e setVertexBytes:&u length:sizeof(u) atIndex:2];
    if (!shadow_only) {
      [e setFragmentBuffer:instances offset:0 atIndex:1];
      [e setFragmentBytes:&u length:sizeof(u) atIndex:2];
      [e setFragmentTexture:texture(frame.matcap, stats) atIndex:1];
    }
    for (size_t i = 0; i < frame.draws.size();) {
      const auto &d = frame.draws[i];
      if (d.transparent != transparent) {
        ++i;
        continue;
      }
      size_t end = i + 1;
      auto state = [](const Draw &a) { return a.instance.flags & (Mirrored | Cull); };
      while (end < frame.draws.size()) {
        const Draw &next = frame.draws[end];
        if (next.mesh != d.mesh || next.group.first != d.group.first ||
            next.texture != d.texture || next.opacity != d.opacity ||
            next.transparent != d.transparent || state(d) != state(next))
          break;
        ++end;
      }
      auto &g = geometry(*d.mesh, stats);
      [e setVertexBuffer:g.vertices offset:0 atIndex:0];
      if (!shadow_only) {
        [e setCullMode:(d.instance.flags & Cull) ? MTLCullModeBack : MTLCullModeNone];
        [e setFrontFacingWinding:(d.instance.flags & Mirrored) ? MTLWindingCounterClockwise :
                                                                 MTLWindingClockwise];
        // The mask is one byte per triangle, not a vertex attribute. Offset
        // the primitive index in the shader to preserve Metal buffer alignment.
        [e setFragmentBuffer:g.edges ?: g.indices offset:0 atIndex:0];
        [e setFragmentTexture:texture(d.texture, stats) atIndex:0];
        [e setFragmentTexture:texture(d.opacity, stats) atIndex:2];
      }
      [e drawIndexedPrimitives:MTLPrimitiveTypeTriangle
                    indexCount:size_t(d.group.count) * 3
                     indexType:MTLIndexTypeUInt32
                   indexBuffer:g.indices
             indexBufferOffset:size_t(d.group.first) * 4
                 instanceCount:end - i
                    baseVertex:0
                  baseInstance:i];
      ++stats.calls;
      i = end;
    }
    [e endEncoding];
  }

 public:
  Metal()
  {
    @autoreleasepool {
      device = MTLCreateSystemDefaultDevice();
      check(device != nil && device.supportsShaderBarycentricCoordinates, "device unavailable");
      hardware = device.name.UTF8String;
      queue = [device newCommandQueue];
      check(queue != nil, "command queue");
      static const char source[] =
#include "lumi_shader.hh"
          ;
      NSError *error = nil;
      library = [device newLibraryWithSource:[NSString stringWithUTF8String:source]
                                     options:nil
                                       error:&error];
      check(library != nil, "shader compilation", error);
      auto state = [MTLDepthStencilDescriptor new];
      state.depthCompareFunction = MTLCompareFunctionGreater;
      state.depthWriteEnabled = YES;
      write = [device newDepthStencilStateWithDescriptor:state];
      state.depthWriteEnabled = NO;
      test = [device newDepthStencilStateWithDescriptor:state];
      check(write && test, "depth states");
      opaque = pipeline(false, false);
      resolve = compute(@"resolve_frame");
      Image fallback{1, 1, {0xffffffffu}};
      Stats unused;
      white = texture(&fallback, unused);
    }
  }
  std::string name() const override
  {
    return hardware;
  }

  void render(const Frame &frame, Target out, Stats &stats) override
  {
    @autoreleasepool {
      auto start = Clock::now();
      const auto &u = frame.u;
      bool trans = u.flags & Transparent;
      bool post = (u.flags & SmoothEdges) || u.aperture > 0 || u.scale == 2;
      int w = u.width / u.scale, h = u.height / u.scale;
      size_t n = size_t(w) * h;
      if (trans && !blend)
        blend = pipeline(true, false);
      if (u.shadows > 0 && !caster)
        caster = pipeline(false, true);
      if (post && !filter)
        filter = compute(@"filter_frame");
      if (!frame.media.empty() && !volume)
        volume = compute(@"volume_frame");
      if (out.depth && !depth_copy)
        depth_copy = compute(@"copy_depth");
      target(color, Color, u.width, u.height);
      target(info, Info, u.width, u.height);
      target(depth, Depth, u.width, u.height);
      target(shadow, Depth, u.shadow_size, u.shadow_size);
      if (trans) {
        target(accum, Color, u.width, u.height);
        target(reveal, Reveal, u.width, u.height);
      }
      allocate(instances, sizeof(Instance) * frame.draws.size());
      allocate(output, sizeof(float4) * n);
      if (post)
        allocate(intermediate, sizeof(float4) * u.width * u.height, MTLResourceStorageModePrivate);
      if (out.depth)
        allocate(z, sizeof(float) * n);
      auto *data = static_cast<Instance *>(instances.contents);
      for (size_t i = 0; i < frame.draws.size(); ++i)
        data[i] = frame.draws[i].instance;
      auto cmd = [queue commandBuffer];
      check(cmd != nil, "command buffer");
      if (u.shadows > 0)
        draw(cmd, frame, false, true, stats);
      draw(cmd, frame, false, false, stats);
      if (trans)
        draw(cmd, frame, true, false, stats);
      auto e = [cmd computeCommandEncoder];
      check(e != nil, "compute encoder");
      [e setBytes:&u length:sizeof(u) atIndex:0];
      [e setComputePipelineState:resolve];
      [e setBuffer:post ? intermediate : output offset:0 atIndex:1];
      [e setTexture:color atIndex:0];
      [e setTexture:info atIndex:1];
      [e setTexture:depth atIndex:2];
      [e setTexture:shadow atIndex:3];
      [e setTexture:trans ? accum : white atIndex:4];
      [e setTexture:trans ? reveal : white atIndex:5];
      auto group = MTLSizeMake(16, 8, 1);
      [e dispatchThreads:MTLSizeMake(u.width, u.height, 1) threadsPerThreadgroup:group];
      [e setTexture:depth atIndex:0];
      for (const auto &m : frame.media) {
        [e setComputePipelineState:volume];
        [e setBytes:&m.fog length:sizeof(m.fog) atIndex:2];
        [e setTexture:density(*m.grid, stats) atIndex:1];
        [e dispatchThreads:MTLSizeMake(u.width, u.height, 1) threadsPerThreadgroup:group];
      }
      if (post) {
        [e setComputePipelineState:filter];
        [e setBuffer:output offset:0 atIndex:1];
        [e setBuffer:intermediate offset:0 atIndex:2];
        [e dispatchThreads:MTLSizeMake(w, h, 1) threadsPerThreadgroup:group];
      }
      if (out.depth) {
        [e setComputePipelineState:depth_copy];
        [e setBuffer:z offset:0 atIndex:1];
        [e dispatchThreads:MTLSizeMake(w, h, 1) threadsPerThreadgroup:group];
      }
      [e endEncoding];
      auto ready = Clock::now();
      [cmd commit];
      [cmd waitUntilCompleted];
      check(cmd.status == MTLCommandBufferStatusCompleted, "execution", cmd.error);
      auto rendered = Clock::now();
      memcpy(out.color, output.contents, sizeof(float4) * n);
      if (out.depth)
        memcpy(out.depth, z.contents, sizeof(float) * n);
      stats.gpu_ms = (cmd.GPUEndTime - cmd.GPUStartTime) * 1000;
      stats.setup_ms = Ms(ready - start).count();
      stats.raster_ms = Ms(rendered - ready).count();
      stats.resolve_ms = Ms(Clock::now() - rendered).count();
    }
  }
};
}  // namespace

bool metal_available()
{
  @autoreleasepool {
    return MTLCreateSystemDefaultDevice().supportsShaderBarycentricCoordinates;
  }
}
std::unique_ptr<Renderer> make_metal()
{
  return std::make_unique<Metal>();
}
}  // namespace lumi
