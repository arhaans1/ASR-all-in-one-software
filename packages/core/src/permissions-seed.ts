import { FEATURES, PERMISSIONS, PLATFORM_PLANS, SYSTEM_ROLES } from "./permissions-catalog";

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * SQL that makes the database catalog match permissions-catalog.ts: permissions, system roles and
 * their permissions (idempotent). Pasted into migrations when the catalog changes; a test checks
 * the database matches.
 */
export function permissionSeedSql(): string {
  const perms = PERMISSIONS.map((x) => `(${q(x.key)}, ${q(x.module)}, ${q(x.level)}, ${q(x.label)}, ${Boolean(x.sensitive)}, ${Boolean(x.superadminOnly)})`).join(",\n  ");
  const roles = SYSTEM_ROLES.map((r) => `(${q(r.key)}, ${q(r.level)}, ${q(r.name)}, true, ${r.rank})`).join(",\n  ");
  const grants = SYSTEM_ROLES.flatMap((r) => r.permissions.map((k) => `(${q(r.key)}, ${q(k)})`)).join(",\n  ");
  return `INSERT INTO public.permissions (key, module, level, label, is_sensitive, superadmin_only) VALUES
  ${perms}
ON CONFLICT (key) DO UPDATE SET module = excluded.module, level = excluded.level, label = excluded.label, is_sensitive = excluded.is_sensitive, superadmin_only = excluded.superadmin_only;
--> statement-breakpoint
DELETE FROM public.permissions WHERE key NOT IN (${PERMISSIONS.map((x) => q(x.key)).join(", ")});
--> statement-breakpoint
INSERT INTO public.roles (key, level, name, is_system, rank) VALUES
  ${roles}
ON CONFLICT (key) DO UPDATE SET level = excluded.level, name = excluded.name, rank = excluded.rank;
--> statement-breakpoint
DELETE FROM public.role_permissions rp USING public.roles r WHERE rp.role_id = r.id AND r.is_system;
--> statement-breakpoint
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, g.permission_key FROM (VALUES
  ${grants}
) AS g(role_key, permission_key) JOIN public.roles r ON r.key = g.role_key;`;
}

/** SQL that makes the features catalog and the platform plans match permissions-catalog.ts (idempotent). */
export function featureSeedSql(): string {
  const feats = FEATURES.map((f) => `(${q(f.key)}, ${q(f.label)}, ${q(f.gates)}, ${q(f.defaultState)})`).join(",\n  ");
  const plans = PLATFORM_PLANS.map((p) => `(${q(p.key)}, 'agency', ${q(p.name)})`).join(",\n  ");
  return `INSERT INTO public.features (key, label, gates, default_state) VALUES
  ${feats}
ON CONFLICT (key) DO UPDATE SET label = excluded.label, gates = excluded.gates, default_state = excluded.default_state;
--> statement-breakpoint
INSERT INTO public.plans (key, level, name) VALUES
  ${plans}
ON CONFLICT (key) DO UPDATE SET name = excluded.name;`;
}
