export const SUPER_ADMIN_USERNAME = "p.mireles";
export const SUPER_ADMIN_ERROR = "Super admin access required.";

export function isOfficeAdmin(role) {
  return role === "admin" || role === "superadmin";
}

export function isSuperAdmin(role) {
  return role === "superadmin";
}

export function isAdminPasswordRole(role) {
  return isOfficeAdmin(role);
}

export function denyUnlessSuperAdmin(employee) {
  if (isSuperAdmin(employee?.role)) return;
  const error = new Error(SUPER_ADMIN_ERROR);
  error.status = 403;
  throw error;
}

export function hourlyRateProvided(value) {
  return value != null && value !== "";
}
