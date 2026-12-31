// Collection names are literal, including dots and quotes. Socket indices
// use a different syntax and are handled separately by the graph compiler.
export const namedItem = (collection: string, name: string) =>
  collection + "[" + JSON.stringify(name) + "]";

export const objectPath = (name: string) => namedItem("data.objects", name);
