import "server-only";
import { assertTeamSide, getCustomObject, getProject, updateCustomObject, updateProject, UserFacingError } from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

const link = z.union([z.url().max(2000), z.literal("")]);

/**
 * Edits the app makes on a details form that the connector didn't have yet: a project's details and a custom object's
 * names. Each reads the saved item first and changes only what's passed, as the person under RLS.
 */
export function editTools(tool: ToolFn, ctx: McpCtx) {
  tool(
    "update_project",
    "Change a project's name, operator (operator_id from list_account_people, or null) or its links (Drive folder, assets folder, start video, worksheet; \"\" clears one). Pass only what changes; set_project_status moves it on the board.",
    {
      ...subArg,
      project_id: z.uuid(),
      name: z.string().min(1).max(200).optional(),
      operator_id: z.uuid().nullable().optional(),
      drive_folder_url: link.optional(),
      assets_folder_url: link.optional(),
      start_video_url: link.optional(),
      worksheet_url: link.optional(),
    },
    async ({ sub_account_id, project_id, name, operator_id, drive_folder_url, assets_folder_url, start_video_url, worksheet_url }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "projects");
      assertTeamSide(a);
      const sub = a.scope.subAccountId;
      const p = await ctx.as((tx) => getProject(tx, sub, project_id));
      if (!p) throw new UserFacingError("No project with that id in this client account.");
      await ctx.as((tx) =>
        updateProject(tx, sub, project_id, {
          name: name ?? p.name,
          status: p.status,
          operatorId: operator_id === undefined ? p.operatorId : operator_id,
          driveFolderUrl: drive_folder_url ?? p.driveFolderUrl ?? "",
          assetsFolderUrl: assets_folder_url ?? p.assetsFolderUrl ?? "",
          startVideoUrl: start_video_url ?? p.startVideoUrl ?? "",
          worksheetUrl: worksheet_url ?? p.worksheetUrl ?? "",
        }),
      );
      const now = (await ctx.as((tx) => getProject(tx, sub, project_id)))!;
      return {
        id: now.id,
        name: now.name,
        status: now.status,
        operator: now.operatorId ? { id: now.operatorId, name: now.operatorName } : null,
        links: { drive: now.driveFolderUrl, assets: now.assetsFolderUrl, startVideo: now.startVideoUrl, worksheet: now.worksheetUrl },
        url: `${ctx.origin}/s/${sub}/projects/${now.id}`,
      };
    },
  );

  tool(
    "update_custom_object",
    "Rename a custom object (name and plural_name), change its description or what its records' main field is called (primary_label, default Name). Admins. Its key, fields and records stay; set_custom_object_fields changes fields.",
    {
      ...subArg,
      object_id: z.string().min(1).max(40).describe("The object's id or key"),
      name: z.string().min(1).max(40).optional(),
      plural_name: z.string().min(1).max(40).optional(),
      description: z.string().max(500).optional(),
      primary_label: z.string().min(1).max(40).optional(),
    },
    async ({ sub_account_id, object_id, name, plural_name, description, primary_label }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const o = await ctx.as((tx) => getCustomObject(tx, sub, object_id));
      if (!o) throw new UserFacingError("No custom object with that id or key in this client account.");
      await ctx.as((tx) =>
        updateCustomObject(tx, sub, o.id, {
          name: name ?? o.name,
          pluralName: plural_name ?? o.pluralName,
          description: description ?? o.description,
          primaryLabel: primary_label ?? o.primaryLabel,
        }),
      );
      const now = (await ctx.as((tx) => getCustomObject(tx, sub, o.id)))!;
      return { id: now.id, key: now.key, name: now.name, pluralName: now.pluralName, description: now.description, primaryLabel: now.primaryLabel };
    },
  );
}
