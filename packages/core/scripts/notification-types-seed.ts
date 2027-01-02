// Prints the SQL that makes the database's notification types match src/notification-types.ts:
//   packages/db/node_modules/.bin/tsx packages/core/scripts/notification-types-seed.ts
import { notificationTypeSeedSql } from "../src/notification-types";

console.log(notificationTypeSeedSql());
