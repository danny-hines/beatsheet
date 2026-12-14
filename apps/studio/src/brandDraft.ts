import { graphicFields, type Brand, type BrandGraphic } from "@beatsheet/schema";

/** Preview only exposed fields, preserving the scene's prop types and the saved defaults. */
export function fillGraphic(template: BrandGraphic, edits: Record<string, string | boolean>) {
  const fields = template.fields ?? graphicFields(template);
  const props = { ...template.props };
  const invalid: string[] = [];
  for (const key of fields) {
    if (!Object.hasOwn(edits, key)) continue;
    const raw = edits[key];
    if (typeof props[key] === "number" && typeof raw === "string") {
      if (!raw.trim() || !Number.isFinite(Number(raw))) invalid.push(key);
      else props[key] = Number(raw);
    } else if (typeof raw === typeof props[key]) {
      props[key] = raw;
    }
  }
  return { fields, props, invalid };
}

/** A website suggests type and colors. Keep existing files, editable scenes and the identity of a linked kit. */
export function siteDraft(current: Brand, suggestion: Brand, existing: boolean): Brand {
  return {
    ...current,
    ...(!existing && !current.library ? { name: suggestion.name, id: suggestion.id } : {}),
    colors: { ...current.colors, ...suggestion.colors },
    fonts: { ...current.fonts, ...suggestion.fonts },
  };
}

/** The same field accepts free-form design notes and paths. Visit only one explicit web address. */
export function siteAddress(text: string) {
  const address = text.trim();
  if (!/^https?:\/\/\S+$/i.test(address)) return;
  try {
    const url = new URL(address);
    if (url.hostname && !url.username && !url.password) return url.href;
  } catch {
    // A partial address can still be used in an agent request.
  }
}
