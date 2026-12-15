import { z } from 'zod';

/** Ways into the PWA. Cloudflare Access is a gate in front; password and Google open sessions. */
export const AUTH_MODES = ['password', 'google', 'cloudflare'] as const;
export const authModeSchema = z.enum(AUTH_MODES);
export type AuthMode = z.infer<typeof authModeSchema>;

/** admin: manages users, sees every project and edits agents; member: its own and shared projects. */
export const USER_ROLES = ['admin', 'member'] as const;
export const userRoleSchema = z.enum(USER_ROLES);
export type UserRole = z.infer<typeof userRoleSchema>;

/** The user of APP_PASSWORD and of a Cloudflare-only pod: one admin with no Google account. */
export const OWNER_USER_ID = 'owner';

const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email({ error: 'Escribe un correo válido.' }));

export const currentUserSchema = z.object({
  id: z.string(),
  email: z.string().nullable(),
  name: z.string(),
  role: userRoleSchema,
});
export type CurrentUser = z.infer<typeof currentUserSchema>;

export const meSchema = z.object({
  authenticated: z.literal(true),
  modes: z.array(authModeSchema),
  user: currentUserSchema,
});
export type Me = z.infer<typeof meSchema>;

export const userDtoSchema = currentUserSchema.extend({
  email: z.string(),
  /** Listed in ADMIN_EMAILS: always admin, cannot be removed from the PWA. */
  fromEnv: z.boolean(),
  createdAt: z.string(),
  lastLoginAt: z.string().nullable(),
});
export type UserDto = z.infer<typeof userDtoSchema>;

export const addUserInputSchema = z.object({ email, role: userRoleSchema.default('member') });
export type AddUserInput = z.infer<typeof addUserInputSchema>;

export const updateUserInputSchema = z.object({ role: userRoleSchema });
export type UpdateUserInput = z.infer<typeof updateUserInputSchema>;

/** Why a Google login came back to the login page (?login_error=). */
export const LOGIN_ERRORS = ['not_invited', 'denied', 'expired', 'failed', 'too_many'] as const;
export type LoginError = (typeof LOGIN_ERRORS)[number];

export const loginErrorMessages: Record<LoginError, string> = {
  not_invited: 'Esa cuenta de Google no tiene acceso. Pídele a un administrador que la agregue.',
  denied: 'Cancelaste el inicio de sesión con Google.',
  expired: 'El inicio de sesión tardó demasiado. Inténtalo de nuevo.',
  failed: 'No se pudo iniciar sesión con Google. Inténtalo de nuevo.',
  too_many: 'Demasiados intentos. Espera unos minutos.',
};

export const isLoginError = (value: string | null): value is LoginError =>
  (LOGIN_ERRORS as readonly string[]).includes(value ?? '');

/** Someone who can open a project (F11-02): its owner or a person it was shared with. */
export const projectMemberDtoSchema = z.object({
  userId: z.string(),
  email: z.string().nullable(),
  name: z.string(),
  role: z.enum(['owner', 'member']),
});
export type ProjectMemberDto = z.infer<typeof projectMemberDtoSchema>;

export const addMemberInputSchema = z.object({ email });
export type AddMemberInput = z.infer<typeof addMemberInputSchema>;
