import { describe, expect, it } from "vitest";
import { auditEntityLabel } from "../src/audit";

describe("activity log labels", () => {
  it("names tables in plain words, never as developer table names", () => {
    expect(auditEntityLabel("comm_messages")).toBe("Client Hub message");
    expect(auditEntityLabel("whatsapp_qr_auth")).toBe("WhatsApp (QR) sign-in data");
    expect(auditEntityLabel("opportunities")).toBe("deal");
    // Tables without their own label: words, the last one in the singular.
    expect(auditEntityLabel("meta_ad_accounts")).toBe("Meta ad account");
    expect(auditEntityLabel("comm_call_settings")).toBe("call settings");
    expect(auditEntityLabel("community_categories")).toBe("community category");
    expect(auditEntityLabel("comm_new_things")).toBe("Client Hub new thing");
    expect(auditEntityLabel("lesson_video_positions")).toBe("lesson video position");
    expect(auditEntityLabel("ai_budgets")).toBe("AI budget");
    expect(auditEntityLabel("community_post_follows")).toBe("community post follow");
    expect(auditEntityLabel("tax_profiles")).toBe("tax profile");
    expect(auditEntityLabel("support_access")).toBe("support access");
  });
});
