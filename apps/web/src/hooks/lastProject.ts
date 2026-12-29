/**
 * The last project the person had open (F40): the settings offer a way back to its own
 * settings. It is not state of any screen, only a memory between them.
 */
let last: string | undefined;

export const rememberProject = (projectId: string): void => {
  last = projectId;
};
export const lastProject = (): string | undefined => last;
export const forgetProject = (): void => {
  last = undefined;
};
