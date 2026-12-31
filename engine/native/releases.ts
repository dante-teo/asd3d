export function latest(refs: string) {
  // Annotated tags have a second, peeled ref containing the actual commit.
  const versions = new Map<string, string>();
  for (const line of refs.split("\n")) {
    const tag = /^([0-9a-f]{40})\trefs\/tags\/(v\d+\.\d+\.\d+)(\^\{\})?$/.exec(
      line,
    );
    if (tag && (tag[3] || !versions.has(tag[2]!)))
      versions.set(tag[2]!, tag[1]!);
  }
  const result = [...versions.keys()].sort((a, b) =>
    b.localeCompare(a, "en", { numeric: true }),
  )[0];
  if (!result) throw new Error("No stable release tags found");
  return { tag: result, commit: versions.get(result)! };
}

type Pin = ReturnType<typeof latest>;
export function checkRelease(pinned: Pin, release: Pin) {
  if (release.tag.localeCompare(pinned.tag, "en", { numeric: true }) < 0)
    throw Error(
      "Upstream returned an older release. Keeping the existing pin.",
    );
  if (release.tag === pinned.tag && release.commit !== pinned.commit)
    throw Error("Upstream tag moved. Review before replacing the pin.");
  return release.tag !== pinned.tag;
}
