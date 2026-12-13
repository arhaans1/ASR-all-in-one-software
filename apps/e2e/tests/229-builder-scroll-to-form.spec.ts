import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/FUNNELS.md "Create in place": a button's "When clicked → Scroll to the form" on a builder page whose form sits
// inside a section (so it has no "#form" anchor of its own) still goes to the form, on click and on arriving with "#form".
test("builder pages: Scroll to the form reaches a form placed inside a section", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "ScrollToForm");
  const fields = [{ id: "email", kind: "email", label: "Your email", placeholder: null, required: true, options: [], customFieldKey: null, param: null, showIf: null }];
  const [form] = await db<{ id: string }[]>`insert into forms (agency_id, sub_account_id, name, fields) values (${agencyId}, ${subAccountId}, 'Guide', ${db.json(fields)}) returning id`;
  const formBlock = { id: "f1", type: "form", props: { heading: "Get the guide", subheading: null, formId: form!.id } };
  const content = {
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "", description: "" },
    root: [
      {
        id: "s1",
        type: "section",
        props: {},
        children: [
          {
            id: "r1",
            type: "row",
            props: {},
            children: [
              {
                id: "c1",
                type: "column",
                props: {},
                children: [
                  { id: "h1", type: "heading", props: { text: "Big offer", level: 1 } },
                  { id: "b1", type: "button", props: { label: "Send me the guide", href: "#form", variant: "primary", size: "md" } },
                  // Spacers go up to 1000px each.
                  ...[1, 2, 3].map((n) => ({ id: `sp${n}`, type: "spacer", props: { height: 1000 } })),
                  formBlock,
                ],
              },
            ],
          },
        ],
      },
    ],
    sections: [{ id: "f1", type: "form", heading: "Get the guide", subheading: null, formId: form!.id }],
  };
  await db`insert into pages (agency_id, sub_account_id, title, slug, content, published_content, published_at)
    values (${agencyId}, ${subAccountId}, 'Offer', 'scroll-offer', ${db.json(content)}, ${db.json(content)}, now())`;

  const visitor = await browser.newContext();
  const p = await visitor.newPage();
  await p.goto(`/p/${subAccountId}/scroll-offer`);
  const email = p.getByLabel("Your email");
  await expect(email).toBeAttached();
  await expect(email).not.toBeInViewport();
  await p.getByRole("link", { name: "Send me the guide" }).click();
  await expect(email).toBeInViewport();
  expect(new URL(p.url()).hash).toBe("#form");

  // Arriving on "…#form" goes there too.
  const p2 = await visitor.newPage();
  await p2.goto(`/p/${subAccountId}/scroll-offer#form`);
  await expect(p2.getByLabel("Your email")).toBeInViewport();
  await visitor.close();
});
