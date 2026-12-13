---
title: Companies and custom objects
summary: Keep the businesses your contacts work at as companies, and create your own record types (like Properties, Vehicles or Policies) with their own fields, linked to contacts, deals and companies.
area: contacts
position: 40
---

Two parts of Contacts help you keep more than people:

- **Companies** are the businesses your contacts work at, with their details, contacts and deals in one place.
- **Custom objects** are record types you design yourself, like Properties for a real estate business, Vehicles for a garage or Policies for an insurance agent. Each record has its own fields and links to contacts, deals and companies.

Find both at the top of the **Contacts** page: click **Companies** or **Objects**.

## Who can use it

- Both need the **Contacts** module and the **Open contacts** permission. Everyone who can open Contacts sees companies and records.
- Adding, changing and deleting **companies** and **records** follow the contact permissions: **Add contacts**, **Edit contacts** and **Delete contacts**. Linking records to deals or companies needs **Edit contacts**. Importing records needs **Add contacts**.
- Creating, editing and deleting **custom objects** themselves (and their fields) is for admins of the account.
- You only see links to contacts and deals you're allowed to see.

## Companies

### How companies and contacts stay in step

A contact belongs to at most one company, and the contact's **Company** field and the link always match:

- Linking a contact to a company sets its company name.
- Typing a company name on a contact (by hand, on a form, in an import, in a merge or through an AI app) links it to the company of that name, ignoring upper and lower case and spaces. If there's no such company, the contact is unlinked.
- Adding a company links every contact that already has its name.
- Renaming a company renames it on its contacts.
- Deleting a company keeps its contacts, unlinked, with the company name still on them.

### See your companies

**Companies** lists every company with its **Industry**, **Owner**, number of **Contacts** and **Open deals**. Use **Search companies** to find one by name, website or industry.

### Add a company

1. Click **Add company**.
2. Fill in the **Company name** and any of: **Website**, **Phone**, **Email**, **Industry**, **Billing address**, **GSTIN**, **PAN**, **State** and **Notes**.
3. Save. "Contacts whose company name matches are linked to it."

Company names are unique in an account ("There's already a company with that name in this account.").

### Make companies from your existing contacts

If your contacts already have company names typed in, click **Add from contacts**. A company is made for every company name that doesn't have one yet, and those contacts are linked. You see, for example, "Added 12 companies and linked 30 contacts." If there's nothing to do: "Every company name on your contacts already has a company."

### A company's page

Click a company to open it. You see:

- Its details, with **Edit** to change them and **Delete** to remove the company ("Its contacts stay, with the company name still on them.").
- **Contacts**: the people at the company. Use **Add a contact to this company** to pick a contact that has no company yet. Use the unlink icon next to a contact to remove them from the company.
- **Deals**: the deals of the company's contacts.
- **Records**: custom object records linked to this company, with **Link** to add one.

### Billing details

A company's GSTIN, PAN, state and billing address are used on proposals, estimates, contracts and invoices. You can type them in, or send the contact a form to fill in themselves from the **Billing details** card on the contact's page (**Request billing details**). See [Documents and invoices](/help/documents-and-invoices).

## Custom objects

### Create a custom object (admins)

1. Open **Contacts** › **Objects** and click **New object**.
2. Fill in:
   - **Name (one)**, for example `Property`.
   - **Name (many)**, for example `Properties`.
   - **What each record is called**, for example `Address` for properties or `Registration number` for vehicles. This is the record's name field.
   - **Description** (optional).
3. Click **Create**. Then add its fields.

Up to 20 custom objects per account.

### Add and change fields (admins)

On the object's page, the **Fields** card lists the record's name plus its fields.

1. Add a field: enter the **Field name**, choose the **Type** and, for choice fields, the **Choices (one per line)**.
2. Use the up and down arrows to reorder fields.
3. Click **Save fields**.

Field types are the same as contact custom fields: text, number, money, dropdowns, checkboxes, yes / no, dates and so on. Up to 50 fields per object.

- A saved field can be renamed but keeps its type ("[Field] can't change type. Add a new field instead.").
- Removing a field hides its values; they aren't lost.
- Two fields can't have the same name.

Use **Edit** on the object's page to change its names and description. **Delete object** deletes the object and all its records. "This can't be undone."

### Add a record

1. Open the object (for example **Properties**).
2. Click **Add [name]** (for example **Add property**).
3. Fill in the name and fields, and save.

The object's page lists its records with the first three fields as columns and how many contacts each is linked to. Search by name to find one.

### A record's page

Click a record to open it. You see its details (**Edit** to change them, **Delete** to remove it; "Its contacts stay.") and three cards:

- **Contacts**: link a contact with **Link** (pick a contact), or unlink one.
- **Deals**: link a deal (GoHighLevel calls these associations). A deal link opens the Opportunities board with that deal open.
- **Companies**: link a company.

Deleting a contact, deal or company removes its links, not the records.

### Records on contacts, deals and companies

- A contact's page has a **Records** card listing the records linked to them, with **Link** to add one.
- A deal's panel on the Opportunities board has a **Records** section (**Link a record**).
- A company's page has a **Records** card.

### Import records from a CSV

1. On the object's page click **Import CSV**.
2. Choose a CSV file with one row per record, the first row naming the columns. **Download a sample file** gives you the header row.
3. Import.

How columns are read:

- The record's name goes in a column named after **What each record is called** (or "Name").
- Other columns match fields by their name or key.
- A **Contact email** (or **Email**) or **Contact phone** (or **Phone**) column links each record to that contact. Phones match on the last 10 digits; if several contacts match, the oldest is used.
- Rows with a bad value (a word in a number field, a choice that isn't on the list, no name) are skipped and listed with their line. Columns that match nothing are listed as left out.

Limits: up to 1,000 rows and 2 MB per file.

### Export records

**Export CSV** on the object's page downloads its records (newest first, up to 10,000) with the same columns Import CSV reads: the name, every field, **Contact email** and **Contact phone** of the first linked contact, then every linked contact's name and the date added. You can edit the file and import it back.

## How it connects

- **Filter contacts by records**: on the Contacts list, **Filters** › **Custom object records** finds contacts with (or without) a linked record of an object, optionally by the record's name or a field value. Save it as a smart list. See [Contacts](/help/contacts).
- **Automations**: the trigger **Custom object record added or changed** starts when a record is linked to a contact, or for every linked contact when a record's name or values change (optionally one field). Steps can use `{{record.name}}`, `{{record.object}}` and `{{record.<field key>}}`. The step **Create or update custom object record** adds or changes a record for the contact. See [Automations](/help/automations).
- **Deals**: companies show their contacts' deals, and records can link to deals. See [Opportunities](/help/opportunities).
- **Documents**: company billing details fill proposals and invoices. See [Documents and invoices](/help/documents-and-invoices).

## Use it from AI apps (MCP)

Companies:

- `list_companies`, `get_company`: list companies (search by name, website or industry) and open one with its contacts and deals.
- `export_csv` with `kind: "object_records"` and `object_id`: the same CSV as an object's **Export CSV**, with the columns **Import CSV** reads.
- `create_company`, `update_company`, `delete_company`: add, change or delete a company.
- `link_contacts_to_company`: link contacts to a company, or unlink them.
- `create_companies_from_contacts`: the same as **Add from contacts**.

Custom objects:

- `list_custom_objects`: objects with their fields and record counts.
- `create_custom_object`, `set_custom_object_fields`, `delete_custom_object`: manage objects (admins).
- `list_object_records`, `get_object_record`: list and open records.
- `create_object_record`, `update_object_record`, `delete_object_record`: add, change or delete records.
- `link_object_record_contacts`: link or unlink contacts.
- `link_object_record_to`: link or unlink deals and companies.
- `import_object_records`: add many records at once, like Import CSV.

## Troubleshooting

- **"There's already a company with that name in this account."**: open the existing company instead (search for it).
- **"You don't have permission to delete companies in this account."**: you need **Delete contacts**.
- **"That contact wasn't found, or you can't edit it."**: the contact may be outside the records you can see, or you lack **Edit contacts**.
- **"An account can have up to 20 custom objects."**: delete an object you no longer use.
- **"Two fields are called "…". Give each field its own name."**: rename one of them.
- **"The file needs a "[name]" column."**: add a column named after what each record is called (or "Name").
- **"That file is larger than 2 MB."** or more than 1,000 rows: split the file.
- **A deal link I added isn't shown to a teammate**: they only see deals they're allowed to see in Opportunities.
