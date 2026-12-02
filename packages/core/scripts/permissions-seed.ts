// Prints catalog seed SQL for a migration:
//   pnpm exec tsx scripts/permissions-seed.ts            → permissions and system roles
//   pnpm exec tsx scripts/permissions-seed.ts features   → features and platform plans
import { featureSeedSql, permissionSeedSql } from "../src/permissions-seed";

console.log(process.argv[2] === "features" ? featureSeedSql() : permissionSeedSql());
