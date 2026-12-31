// SPDX-License-Identifier: GPL-3.0-or-later
// Narrow C ABI for the upstream Mantaflow solver. TypeScript sequences the
// same grid, combustion, pressure, particle and surface kernels used by Blender.
#include "manta.h"
#include "grid.h"
#include "levelset.h"
#include "mesh.h"
#include "shapes.h"
#include "particle.h"
#include "kernels.h"
#include <cstring>
#include <memory>
#include <string_view>
#include <stdexcept>

void asd_mesh_region(int, int, int, const float *, const float *, int, const int *, int, float *);
namespace {
using namespace Manta;
using std::string_view;
static_assert(sizeof(Real) == sizeof(float) && sizeof(Vec3) == 3 * sizeof(float));
using Scalar = Grid<Real>;
using Velocities = ParticleDataImpl<Vec3>;

struct Gas {
  Scalar density, heat, fuel, react, flame;
  explicit Gas(FluidSolver *s) : density(s), heat(s), fuel(s), react(s), flame(s) {}
};

struct Spray {
  BasicParticleSystem parts;
  Velocities velocity, force;
  ParticleDataImpl<Real> life;
  Scalar air, crest, energy, neighbors;
  Grid<Vec3> normal;
  explicit Spray(FluidSolver *s)
      : parts(s),
        velocity(s),
        force(s),
        life(s),
        air(s),
        crest(s),
        energy(s),
        neighbors(s),
        normal(s)
  {
    parts.registerPdata(&velocity);
    parts.registerPdata(&force);
    parts.registerPdata(&life);
  }
};

struct Water {
  BasicParticleSystem parts;
  Velocities velocity, cx, cy, cz;
  ParticleIndexSystem indices;
  Grid<int> index;
  MACGrid old, weights, mapped;
  LevelsetGrid phi, inlet, surface, particlePhi;
  Scalar curvature;
  Mesh mesh;
  std::unique_ptr<Spray> spray;
  explicit Water(FluidSolver *s)
      : parts(s),
        velocity(s),
        cx(s),
        cy(s),
        cz(s),
        indices(s),
        index(s),
        old(s),
        weights(s),
        mapped(s),
        phi(s),
        inlet(s),
        surface(s),
        particlePhi(s),
        curvature(s),
        mesh(s)
  {
    parts.registerPdata(&velocity);
    parts.registerPdata(&cx);
    parts.registerPdata(&cy);
    parts.registerPdata(&cz);
    phi.setConst(9999);
  }
};

struct Flow {
  FluidSolver solver;
  FlagGrid flags;
  MACGrid vel;
  Scalar pressure;
  LevelsetGrid obstacles;
  std::unique_ptr<MACGrid> obstacleVelocity;
  std::unique_ptr<Gas> gas;
  std::unique_ptr<Water> water;
  explicit Flow(Vec3i resolution, bool liquid, const std::string &open)
      : solver(resolution), flags(&solver), vel(&solver), pressure(&solver), obstacles(&solver)
  {
    std::string walls = "xXyYzZ";
    for (char side : open) {
      auto pos = walls.find(side);
      if (pos == std::string::npos)
        throw std::invalid_argument("Unknown or repeated domain boundary");
      walls[pos] = ' ';
    }
    flags.initDomain(0, walls, "", "", open, &obstacles);
    flags.initDomain(0, "xXyYzZ", "", "", "", nullptr);
    setOpenBound(flags, 0, open);
    if (liquid) {
      flags.fillGrid(FlagGrid::TypeEmpty);
      water = std::make_unique<Water>(&solver);
    }
    else {
      flags.fillGrid(FlagGrid::TypeFluid);
      gas = std::make_unique<Gas>(&solver);
    }
  }
  ~Flow()
  {
    releaseMG(&solver);
  }
  Scalar &field(string_view name)
  {
    if (name == "obstacles")
      return obstacles;
    if (name == "pressure")
      return pressure;
    if (gas) {
      if (name == "density")
        return gas->density;
      if (name == "heat")
        return gas->heat;
      if (name == "fuel")
        return gas->fuel;
      if (name == "react")
        return gas->react;
      if (name == "flame")
        return gas->flame;
    }
    else {
      if (name == "phi")
        return water->phi;
      if (name == "inlet")
        return water->inlet;
    }
    throw std::invalid_argument("Unknown grid");
  }

  int liquid(string_view op, Real a, Real b, Real c, void *buffer, int count)
  {
    auto &w = *water;
    if (op == "sampleLevelsetWithParticles") {
      int start = int(w.parts.size());
      w.velocity.setSource(nullptr);
      sampleLevelsetWithParticles(w.inlet, flags, w.parts, 2, .12, false, true);
      w.velocity.setConstRange(Vec3(a, b, c), start, int(w.parts.size()));
    }
    else if (op == "advectInGrid")
      w.parts.advectInGrid(flags, vel, 2, false, true);
    else if (op == "pushOutofObs")
      pushOutofObs(w.parts, flags, obstacles, a);
    else if (op == "gridParticleIndex")
      gridParticleIndex(w.parts, w.indices, flags, w.index);
    else if (op == "markFluidCells")
      markFluidCells(w.parts, flags, &obstacles);
    else if (op == "unionParticleLevelset")
      unionParticleLevelset(w.parts, w.indices, flags, w.index, w.particlePhi, a);
    else if (op == "join")
      w.phi.join(w.particlePhi);
    else if (op == "extrapolateLsSimple")
      extrapolateLsSimple(w.phi, int(a), bool(b));
    else if (op == "setBoundNeumann")
      w.phi.setBoundNeumann(0);
    else if (op == "addConst")
      w.phi.addConst(a);
    else if (op == "combineGridVel")
      combineGridVel(w.mapped, w.weights, vel, &w.phi, a, 0);
    else if (op == "improvedParticleLevelset")
      improvedParticleLevelset(w.parts, w.indices, flags, w.index, w.surface, a, int(b), int(b));
    else if (op == "reinitMarching")
      w.phi.reinitMarching(flags, a);
    else if (op == "updateFromLevelset")
      flags.updateFromLevelset(w.phi);
    else if (op == "mapPartsToMAC")
      mapPartsToMAC(flags, w.mapped, w.old, w.parts, w.velocity, &w.weights);
    else if (op == "apicMapPartsToMAC")
      apicMapPartsToMAC(flags, vel, w.parts, w.velocity, w.cx, w.cy, w.cz, &w.weights);
    else if (op == "apicMapMACGridToParts")
      apicMapMACGridToParts(w.velocity, w.cx, w.cy, w.cz, w.parts, vel, flags);
    else if (op == "extrapolateMACFromWeight")
      extrapolateMACFromWeight(w.mapped, w.weights, int(a));
    else if (op == "extrapolateMACSimple")
      extrapolateMACSimple(flags, vel, int(a));
    else if (op == "copyVelocity")
      w.old.copyFrom(vel);
    else if (op == "cgSolveDiffusion")
      cgSolveDiffusion(flags, vel, a);
    else if (op == "getCurvature")
      getCurvature(w.curvature, w.phi);
    else if (op == "adjustNumber") {
      w.velocity.setSource(&vel, true);
      adjustNumber(w.parts, vel, flags, int(a), int(b), w.phi, c, -1, &obstacles);
    }
    else if (op == "flipVelocityUpdate")
      flipVelocityUpdate(flags, vel, w.old, w.parts, w.velocity, a);
    else if (op == "resetOutflow")
      resetOutflow(flags, &w.phi, &w.parts, nullptr, &w.index, &w.indices);
    else if (op == "createMesh")
      w.surface.createMesh(w.mesh);
    else if (op == "vertexCount")
      return w.mesh.numNodes();
    else if (op == "triangleCount")
      return w.mesh.numTris();
    else if (op == "vertices") {
      if (!buffer || count != w.mesh.numNodes() * 3)
        throw std::invalid_argument("Invalid vertex buffer");
      auto *out = static_cast<float *>(buffer);
      for (const auto &node : w.mesh.getNodeData()) {
        *out++ = node.pos.x;
        *out++ = node.pos.y;
        *out++ = node.pos.z;
      }
    }
    else if (op == "triangles") {
      if (!buffer || count != w.mesh.numTris() * 3)
        throw std::invalid_argument("Invalid index buffer");
      auto *out = static_cast<int *>(buffer);
      for (int i = 0; i < w.mesh.numTris(); i++)
        for (int j = 0; j < 3; j++)
          *out++ = w.mesh.tris(i).c[j];
    }
    else if (op == "flipComputeSecondaryParticlePotentials") {
      if (!w.spray)
        w.spray = std::make_unique<Spray>(&solver);
      auto &s = *w.spray;
      flipComputeSecondaryParticlePotentials(s.air,
                                             s.crest,
                                             s.energy,
                                             s.neighbors,
                                             flags,
                                             vel,
                                             s.normal,
                                             w.phi,
                                             2,
                                             5,
                                             20,
                                             2,
                                             8,
                                             1,
                                             5,
                                             a);
    }
    else if (op == "flipSampleSecondaryParticles" && w.spray) {
      auto &s = *w.spray;
      flipSampleSecondaryParticles("single",
                                   flags,
                                   vel,
                                   s.parts,
                                   s.velocity,
                                   s.life,
                                   .4f,
                                   1.f,
                                   s.air,
                                   s.crest,
                                   s.energy,
                                   s.neighbors,
                                   .4f,
                                   .77f,
                                   40 * a,
                                   200 * a);
    }
    else if (op == "flipUpdateSecondaryParticles" && w.spray) {
      auto &s = *w.spray;
      flipUpdateSecondaryParticles("linear",
                                   s.parts,
                                   s.velocity,
                                   s.life,
                                   s.force,
                                   flags,
                                   vel,
                                   s.neighbors,
                                   2,
                                   Vec3(a, b, c),
                                   .5f,
                                   .6f,
                                   .4f,
                                   .77f,
                                   0,
                                   false);
    }
    else if (op == "flipDeleteParticlesInObstacle" && w.spray)
      flipDeleteParticlesInObstacle(w.spray->parts, flags);
    else if (op == "secondaryCount")
      return w.spray ? int(w.spray->parts.size()) : 0;
    else if (op == "secondary" && w.spray) {
      auto &s = w.spray->parts;
      if (!buffer || count != int(s.size()) * 4)
        throw std::invalid_argument("Invalid particle buffer");
      auto *out = static_cast<float *>(buffer);
      for (int i = 0; i < int(s.size()); i++) {
        const Vec3 pos = s.getPos(i);
        *out++ = pos.x;
        *out++ = pos.y;
        *out++ = pos.z;
        *out++ = s.isActive(i) ? float(s.getStatus(i)) : 0.f;
      }
    }
    else if (op == "particleCount")
      return int(w.parts.size());
    else
      throw std::invalid_argument("Unknown liquid kernel");
    return 0;
  }

  int run(string_view op, string_view name, Real a, Real b, Real c, void *buffer, int count)
  {
    if (op == "read" || op == "write") {
      const int size = flags.getSizeX() * flags.getSizeY() * flags.getSizeZ();
      if (!buffer || count != size * (name == "vel" || name == "obstacleVelocity" ? 3 : 1))
        throw std::invalid_argument("Invalid grid buffer");
      void *data;
      if (name == "vel")
        data = vel.getData();
      else if (name == "obstacleVelocity") {
        if (!obstacleVelocity)
          obstacleVelocity = std::make_unique<MACGrid>(&solver);
        data = obstacleVelocity->getData();
      }
      else if (name == "flags")
        data = flags.getData();
      else
        data = field(name).getData();
      if (op == "write")
        std::memcpy(data, buffer, count * 4);
      else
        std::memcpy(buffer, data, count * 4);
    }
    else if (op == "dt") {
      solver.mDt = a;
      solver.mFrameLength = a;
    }
    else if (op == "step")
      solver.step();
    else if (op == "advectSemiLagrange") {
      GridBase *grid = name == "vel" ? static_cast<GridBase *>(&vel) : &field(name);
      advectSemiLagrange(&flags, &vel, grid, int(a), b, 1, false, -1, 2, 2);
    }
    else if (op == "setWallBcs")
      setWallBcs(flags, vel, obstacleVelocity.get());
    else if (op == "addGravity")
      addGravity(flags, vel, Vec3(a, b, c), nullptr, false);
    else if (op == "solvePressure") {
      solvePressure(vel,
                    pressure,
                    flags,
                    1e-4f,
                    water ? &water->phi : nullptr,
                    nullptr,
                    nullptr,
                    nullptr,
                    1e-4f,
                    1.5f,
                    true,
                    1,
                    false,
                    false,
                    true,
                    water && a ? &water->curvature : nullptr,
                    a);
    }
    else if (op == "vorticityConfinement")
      vorticityConfinement(vel, flags, a);
    else if (op == "multiply")
      field(name).multConst(a);
    else if (water)
      return liquid(op, a, b, c, buffer, count);
    else if (op == "processBurn")
      processBurn(
          gas->fuel, gas->density, gas->react, nullptr, nullptr, nullptr, &gas->heat, a, b);
    else if (op == "updateFlame")
      updateFlame(gas->react, gas->flame);
    else if (op == "addBuoyancy")
      addBuoyancy(flags, field(name), vel, Vec3(0, 0, -1), a, false);
    else if (op == "resetOutflow")
      resetOutflow(flags, nullptr, nullptr, &field(name));
    else
      throw std::invalid_argument("Unknown gas kernel");
    return 0;
  }
};
thread_local std::string error;
}  // namespace

#define API extern "C" __attribute__((visibility("default")))
API const char *manta_error()
{
  return error.c_str();
}
API Flow *manta_create(int x, int y, int z, int water, const char *open)
{
  try {
    for (int n : {x, y, z})
      if (n < 8 || n > 258)
        throw std::invalid_argument("Invalid domain resolution");
    Manta::gDebugLevel = 0;
    return new Flow(Vec3i(x, y, z), water, open);
  }
  catch (const std::exception &e) {
    error = e.what();
    return nullptr;
  }
}
// Cell centers, positions and half extents use Mantaflow grid units.
API int manta_region(Flow *flow,
                     const float *params,
                     const float *points,
                     int nv,
                     const int *indices,
                     int nf,
                     float *out,
                     int count)
{
  try {
    const auto &flags = flow->flags;
    if (!out || !params || count != flags.getSizeX() * flags.getSizeY() * flags.getSizeZ())
      throw std::invalid_argument("Invalid field size");
    auto *solver = &flow->solver;
    const Manta::Vec3 center(params[0], params[1], params[2]);
    Manta::LevelsetGrid grid(solver);
    if (nv) {
      if (!indices || !points || nv < 3 || nf < 1)
        throw std::invalid_argument("Missing region mesh");
      asd_mesh_region(flags.getSizeX(),
                      flags.getSizeY(),
                      flags.getSizeZ(),
                      params,
                      points,
                      nv,
                      indices,
                      nf,
                      out);
      return 0;
    }
    else if (params[4] > 0) {
      Manta::Vec3 half(params[3], params[4], params[5]);
      Manta::Box box(solver, center, center - half, center + half);
      box.generateLevelset(grid);
    }
    else {
      Manta::Sphere sphere(solver, center, params[3]);
      sphere.generateLevelset(grid);
    }
    std::memcpy(out, grid.getData(), count * sizeof(float));
    return 0;
  }
  catch (const std::exception &e) {
    error = e.what();
    return -1;
  }
}
API void manta_destroy(Flow *flow)
{
  delete flow;
}
API int manta_run(Flow *flow,
                  const char *op,
                  const char *name,
                  float a,
                  float b,
                  float c,
                  void *buffer,
                  int count)
{
  try {
    return flow->run(op, name, a, b, c, buffer, count);
  }
  catch (const std::exception &e) {
    error = e.what();
    return -1;
  }
}
