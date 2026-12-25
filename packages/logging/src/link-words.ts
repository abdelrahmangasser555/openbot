const LONGEST_LINK_START = 2_048;
const LINK_PATH_START = /(?:^|[\s"'`<>()[\]|*])https?:\/\/[^\s"'`<>()[\]|/?#@\\]+(?:\/[^\s"'`<>()[\]|?#\\]*)?$/iu;
const LINK_PART_CONTINUES = /[%+~=&@$]/u;
const VENDOR_KEY = /^sk-(?:admin|ant|api|cp|kimi|lf|litellm|live|or|proj|sp|svcacct|test|ws)-/u;
const SENTENCE_END = /\.+$/u;
const FILE_EXTENSION = /\.[a-z0-9]{1,5}$/u;
const FIRST_WORD = /^[a-z]{2,20}$/u;
const LONG_WORD = /^[a-z]{3,}$/u;
const WORD_OR_NUMBER = /^(?:[asu]|[a-z]{2,20}|[0-9]{1,10}|[a-z]{1,6}[0-9]{1,2}[a-z]?|[0-9]{1,3}[a-z]{1,2})$/u;

export function isWordsInLinkPath(text: string, start: number, end: number): boolean {
  if (text.charAt(start - 1) !== "/" || LINK_PART_CONTINUES.test(text.charAt(end))) return false;
  if (!readsAsWords(text.slice(start, end))) return false;
  return LINK_PATH_START.test(text.slice(Math.max(0, start - 1 - LONGEST_LINK_START), start - 1));
}

function readsAsWords(part: string): boolean {
  if (!part.startsWith("sk-") || VENDOR_KEY.test(part)) return false;
  const words = part.replace(SENTENCE_END, "").replace(FILE_EXTENSION, "").split("-").slice(1);
  return (
    words.length >= 2 &&
    FIRST_WORD.test(words[0] ?? "") &&
    words.some((word) => LONG_WORD.test(word)) &&
    words.every((word) => WORD_OR_NUMBER.test(word))
  );
}
