/** `DropdownMenuItem` or `leadingIcon` as words: `Dropdown menu item`. */
export function humanizeName(name: string): string {
  const words = name
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * A component option as people read it. Short size names such as `sm` and
 * `2xl` stay as they are, as Tailwind writes them.
 */
export function optionWords(name: string): string {
  return name.length <= 3 ? name : humanizeName(name);
}
