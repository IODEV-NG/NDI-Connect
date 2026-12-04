// Node module hooks: component files import ".css"; in unit tests those imports are no-ops.
export async function resolve(specifier, context, nextResolve) {
  if (specifier.endsWith(".css")) {
    const resolved = await nextResolve(specifier, context).catch(() => null);
    return {
      url: resolved?.url ?? new URL(specifier, context.parentURL).href,
      shortCircuit: true,
    };
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.endsWith(".css")) {
    return { format: "module", source: "export default {};", shortCircuit: true };
  }
  return nextLoad(url, context);
}
