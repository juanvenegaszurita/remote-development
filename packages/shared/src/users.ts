import { z } from 'zod';

/**
 * Ways into the PWA. Cloudflare Access is a gate in front; the password and a code sent by
 * email open sessions.
 */
export const AUTH_MODES = ['password', 'email', 'cloudflare'] as const;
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

/** Length of the login code sent by email. */
export const LOGIN_CODE_LENGTH = 6;

export const emailCodeRequestSchema = z.object({ email });
export type EmailCodeRequest = z.infer<typeof emailCodeRequestSchema>;

export const emailLoginSchema = z.object({
  email,
  code: z
    .string()
    .trim()
    .regex(new RegExp(`^\\d{${LOGIN_CODE_LENGTH}}$`), { error: 'El código tiene 6 dígitos.' }),
});
export type EmailLogin = z.infer<typeof emailLoginSchema>;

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
