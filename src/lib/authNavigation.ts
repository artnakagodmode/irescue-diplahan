import type { UserRole } from '@/types/index';

const ROLE_HOME_PATH: Record<UserRole, string> = {
  resident: '/resident',
  ldrrmo_staff: '/dashboard',
  supervisor: '/dashboard',
  admin: '/dashboard',
};

export function getRoleHomePath(role: UserRole) {
  return ROLE_HOME_PATH[role];
}
