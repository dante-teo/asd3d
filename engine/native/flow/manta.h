// SPDX-License-Identifier: Apache-2.0
// Native object ownership for Blender's preprocessed Mantaflow kernels.
// Solvers own their grids directly. There is no scripting runtime or registry.
#ifndef _MANTA_H
#define _MANTA_H
#include "general.h"
#include "vectorbase.h"
#include "vector4d.h"
#include <map>
#include <string>
#include <vector>
namespace Manta {
class FluidSolver;
class PbClass {
 protected:
  FluidSolver *mParent;
  std::string mName;
  bool mHidden = false;

 public:
  explicit PbClass(FluidSolver *parent, const std::string &name = "")
      : mParent(parent), mName(name)
  {
  }
  virtual ~PbClass() = default;
  void setName(const std::string &name)
  {
    mName = name;
  }
  std::string getName() const
  {
    return mName;
  }
  FluidSolver *getParent() const
  {
    return mParent;
  }
  void setParent(FluidSolver *parent)
  {
    mParent = parent;
  }
  void checkParent()
  {
    if (!mParent)
      throw Error("A solver is required");
  }
  bool isHidden() const
  {
    return mHidden;
  }
  void setHidden(bool hidden)
  {
    mHidden = hidden;
  }
};
}  // namespace Manta
#include "fluidsolver.h"
#endif
