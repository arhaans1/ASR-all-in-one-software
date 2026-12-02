// Prints the catalog seed SQL (paste between the "catalog seed" markers in a new migration).
import { permissionSeedSql } from "../src/permissions-seed";

console.log(permissionSeedSql());
