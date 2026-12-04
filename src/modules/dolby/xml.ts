/**
 * Minimal, dependency-free XML reader for SOAP responses from Dolby/Doremi IMS units.
 * Namespace prefixes are stripped so callers can address elements by local name.
 */

export interface XmlNode {
  readonly name: string;
  readonly attributes: Record<string, string>;
  readonly children: XmlNode[];
  text: string;
}

const ENTITY_MAP: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: "\"",
  apos: "'",
};

export function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (match, entity: string) => {
    if (entity.startsWith("#x")) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    if (entity.startsWith("#")) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    return ENTITY_MAP[entity] ?? match;
  });
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function localName(qualifiedName: string): string {
  const index = qualifiedName.indexOf(":");
  return index >= 0 ? qualifiedName.slice(index + 1) : qualifiedName;
}

export function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: "#document", attributes: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  const tagPattern = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[\s\S]*?>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tagPattern.exec(xml)) !== null) {
    const current = stack[stack.length - 1];
    const textBetween = xml.slice(lastIndex, match.index);
    if (textBetween) current.text += decodeXmlEntities(textBetween);
    lastIndex = tagPattern.lastIndex;

    if (match[1] !== undefined) {
      current.text += match[1];
      continue;
    }
    if (match[2] !== undefined) {
      const closing = localName(match[2]);
      for (let index = stack.length - 1; index > 0; index -= 1) {
        if (stack[index].name === closing) {
          stack.length = index;
          break;
        }
      }
      continue;
    }
    if (match[3] === undefined) continue;

    const attributes: Record<string, string> = {};
    const attrPattern = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrPattern.exec(match[4] ?? "")) !== null) {
      attributes[localName(attrMatch[1])] = decodeXmlEntities(attrMatch[2] ?? attrMatch[3] ?? "");
    }

    const node: XmlNode = { name: localName(match[3]), attributes, children: [], text: "" };
    current.children.push(node);
    if (match[5] !== "/") stack.push(node);
  }

  return root;
}

export function findFirst(node: XmlNode | undefined, name: string): XmlNode | undefined {
  if (!node) return undefined;
  for (const child of node.children) {
    if (child.name === name) return child;
    const nested = findFirst(child, name);
    if (nested) return nested;
  }
  return undefined;
}

export function child(node: XmlNode | undefined, name: string): XmlNode | undefined {
  return node?.children.find((item) => item.name === name);
}

export function childrenNamed(node: XmlNode | undefined, name: string): XmlNode[] {
  return node?.children.filter((item) => item.name === name) ?? [];
}

export function childText(node: XmlNode | undefined, name: string): string | undefined {
  const value = child(node, name)?.text.trim();
  return value ? value : undefined;
}

export function childNumber(node: XmlNode | undefined, name: string): number | undefined {
  const value = childText(node, name);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function childBoolean(node: XmlNode | undefined, name: string): boolean | undefined {
  const value = childText(node, name)?.toLowerCase();
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return undefined;
}
