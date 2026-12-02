import { parse, type ParsedToken } from "sugar-high/core";
import { lang, languages } from "sugar-high/lang";

export function highlightExcerpt(
  path: string,
  lines: readonly { text: string }[],
): (readonly ParsedToken[] | undefined)[] | undefined {
  const name = path.split(/[\\/]/u).at(-1) ?? "";
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;
  const language = lang(extension.toLowerCase());
  if (!language || language === "plaintext") return undefined;
  const config = languages.find(entry => entry.id === language)?.config;
  if (!config) return undefined;

  try {
    const { lines: parsed } = parse(lines.map(line => line.text).join("\n"), config);
    if (parsed.length !== lines.length) return undefined;
    return parsed.map((line, index) =>
      line.tokens.map(token => token.value).join("") === lines[index].text ? line.tokens : undefined,
    );
  } catch {
    return undefined;
  }
}
