/**
 * The message being written in each chat and not sent yet (F37). In memory: it survives changing
 * tab, and (through `update.ts`) the page being reloaded to update the app.
 */
const messages = new Map<string, string>();

export const rememberMessage = (key: string, text: string): void => {
  if (text === '') messages.delete(key);
  else messages.set(key, text);
};
export const recallMessage = (key: string): string => messages.get(key) ?? '';
export const exportMessages = (): Array<{ key: string; text: string }> =>
  [...messages].map(([key, text]) => ({ key, text }));
export const importMessages = (list: Array<{ key: string; text: string }>): void => {
  for (const { key, text } of list) if (!messages.has(key)) messages.set(key, text);
};
export const resetMessages = (): void => messages.clear();
