import type { IconName } from '../components/Icon.js';
import type { SettingsSection } from '../route.js';

/**
 * Where each setting of the app lives (F40). Everything that was spread over the buttons of the
 * header and of the project list is here, in one order: from what is about the person, to what
 * is about the AI, the deploy, the access, and the app itself.
 */
export interface SettingsGroup {
  id: string;
  label: string;
}

export interface SectionInfo {
  id: SettingsSection;
  group: SettingsGroup['id'];
  label: string;
  /** One line under the name, so that the list says what each one is for. */
  hint: string;
  icon: IconName;
  /** Changes things for the whole pod: only admins have it. */
  admin?: true;
}

export const SETTINGS_GROUPS: readonly SettingsGroup[] = [
  { id: 'account', label: 'Cuenta' },
  { id: 'ai', label: 'Inteligencia artificial' },
  { id: 'deploy', label: 'Despliegue' },
  { id: 'access', label: 'Acceso' },
  { id: 'about', label: 'Acerca de' },
];

export const SETTINGS: readonly SectionInfo[] = [
  {
    id: 'account',
    group: 'account',
    label: 'Mi cuenta',
    hint: 'Tu perfil, los avisos de este dispositivo y cerrar sesión',
    icon: 'users',
  },
  {
    id: 'appearance',
    group: 'account',
    label: 'Apariencia',
    hint: 'Día, noche o el del dispositivo',
    icon: 'sun',
  },
  {
    id: 'github',
    group: 'account',
    label: 'GitHub',
    hint: 'Tus tokens para clonar, publicar y crear repos',
    icon: 'key',
  },
  {
    id: 'connectors',
    group: 'account',
    label: 'Conectores',
    hint: 'Jira, Gmail y otros servicios que Claude puede usar por ti',
    icon: 'plug',
  },
  {
    id: 'claude',
    group: 'ai',
    label: 'Claude',
    hint: 'La sesión de la suscripción con la que corre Claude',
    icon: 'agent',
    admin: true,
  },
  {
    id: 'cursor',
    group: 'ai',
    label: 'Cursor',
    hint: 'La cuenta o la API key del segundo proveedor de IA',
    icon: 'edit',
    admin: true,
  },
  {
    id: 'agents',
    group: 'ai',
    label: 'Agentes',
    hint: 'Ayudantes de Claude, iguales en todos los proyectos',
    icon: 'agent',
  },
  {
    id: 'orchestrations',
    group: 'ai',
    label: 'Orquestaciones',
    hint: 'Flujos que encadenan a los agentes',
    icon: 'flow',
  },
  {
    id: 'coolify',
    group: 'deploy',
    label: 'Coolify',
    hint: 'La conexión para crear apps y bases de datos desde la app',
    icon: 'globe',
    admin: true,
  },
  {
    id: 'users',
    group: 'access',
    label: 'Personas',
    hint: 'Quién tiene acceso a DevPod y con qué rol',
    icon: 'users',
    admin: true,
  },
  {
    id: 'about',
    group: 'about',
    label: 'Versión',
    hint: 'Qué versión corre y buscar actualizaciones',
    icon: 'info',
  },
];

/** What a person can open: admins have everything, the rest do not see what is for admins. */
export function visibleSettings(role: 'admin' | 'member'): SectionInfo[] {
  return SETTINGS.filter((section) => section.admin !== true || role === 'admin');
}

/** The visible sections by group, in order, without the groups that end up empty. */
export function groupedSettings(
  role: 'admin' | 'member',
): Array<{ group: SettingsGroup; sections: SectionInfo[] }> {
  const visible = visibleSettings(role);
  return SETTINGS_GROUPS.map((group) => ({
    group,
    sections: visible.filter((section) => section.group === group.id),
  })).filter((entry) => entry.sections.length > 0);
}

/** The section to show: the one asked for if the person can have it; if not, none. */
export function allowedSection(
  section: SettingsSection | undefined,
  role: 'admin' | 'member',
): SectionInfo | undefined {
  return visibleSettings(role).find((info) => info.id === section);
}
