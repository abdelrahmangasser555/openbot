// Change the user-facing name here. Technical identifiers and data paths keep their original names.
export const DEVSPACE_ASSISTANT_APP_NAME = "Devsist";
export const DEVSPACE_ASSISTANT_APP_SLUG = "devsist";

// Preserve paths, URLs, file names, environment variables, and other technical identifiers.
export const DEVSPACE_BRAND_PATTERN = String.raw`(?<![A-Za-z0-9_./\\@-])OpenBot(?![A-Za-z0-9_/@\\]|\.[A-Za-z0-9])`;

export function devSpaceBrandText(text: string): string {
  if (!text.includes("OpenBot")) return text;
  if (/copyright|synthetify labs|polyform/i.test(text)) return text;
  return text.replace(new RegExp(DEVSPACE_BRAND_PATTERN, "g"), () => DEVSPACE_ASSISTANT_APP_NAME);
}
