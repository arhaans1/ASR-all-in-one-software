"use server";

import { createCompaniesFromContacts, createCompany, deleteCompany, setContactsCompany, updateCompany, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

/** A company's name shows on its contacts: refresh everything under Contacts. */
const refresh = (subAccountId: string) => revalidatePath(`/s/${subAccountId}/contacts`, "layout");

function companyFromForm(form: FormData) {
  return {
    name: formText(form, "name"),
    website: formText(form, "website"),
    phone: formText(form, "phone"),
    email: formText(form, "email"),
    address: formText(form, "address"),
    industry: formText(form, "industry"),
    description: formText(form, "description"),
    gstin: formText(form, "gstin"),
    pan: formText(form, "pan"),
    stateCode: formText(form, "stateCode"),
  };
}

export async function createCompanyAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const result = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    id = await asUser((tx) => createCompany(tx, { agencyId: ctx.agency.id, subAccountId }, companyFromForm(form)));
  });
  if (!result?.ok) return result;
  refresh(subAccountId);
  redirect(`/s/${subAccountId}/contacts/companies/${id}`);
}

export async function updateCompanyAction(subAccountId: string, companyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => updateCompany(tx, subAccountId, companyId, companyFromForm(form)));
  });
  if (result?.ok) refresh(subAccountId);
  return result;
}

export async function deleteCompanyAction(subAccountId: string, companyId: string): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => deleteCompany(tx, subAccountId, companyId));
  });
  if (!result?.ok) return result;
  refresh(subAccountId);
  redirect(`/s/${subAccountId}/contacts/companies`);
}

/** Links one contact (picked by id) to the company. */
export async function linkContactAction(subAccountId: string, companyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    const contactId = formText(form, "contactId");
    const n = await asUser((tx) => setContactsCompany(tx, subAccountId, [contactId], companyId));
    if (!n) throw new UserFacingError("That contact wasn't found, or you can't edit it.");
  });
  if (result?.ok) refresh(subAccountId);
  return result;
}

export async function unlinkContactAction(subAccountId: string, contactId: string): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => setContactsCompany(tx, subAccountId, [contactId], null));
  });
  if (result?.ok) refresh(subAccountId);
  return result;
}

export async function companiesFromContactsAction(subAccountId: string): Promise<ActionState> {
  const result = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    const r = await asUser((tx) => createCompaniesFromContacts(tx, { agencyId: ctx.agency.id, subAccountId }));
    return {
      message: r.companies
        ? `Added ${r.companies} ${r.companies === 1 ? "company" : "companies"} and linked ${r.contacts} ${r.contacts === 1 ? "contact" : "contacts"}.`
        : "Every company name on your contacts already has a company.",
    };
  });
  if (result?.ok) refresh(subAccountId);
  return result;
}
