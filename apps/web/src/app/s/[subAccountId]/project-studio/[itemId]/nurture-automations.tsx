"use client";

import { Workflow } from "lucide-react";
import { nurtureAutomationsAction } from "@/app/nurture-actions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Card, CardBody, CardHeader, Input, Label, Select } from "@/components/ui";

type Option = { id: string; name: string };

/** One click from the nurture document to draft automations (they stay off until someone turns them on). */
export function NurtureAutomations(p: { subAccountId: string; itemId: string; forms: Option[]; products: Option[]; courses: Option[]; calendars: Option[] }) {
  const action = nurtureAutomationsAction.bind(null, p.subAccountId, p.itemId);
  return (
    <Card className="mt-6 max-w-3xl">
      <CardHeader title="Create draft automations" description="Turns these sequences into automations with their triggers, waits and exit goals filled in. They're created switched off: check each one, then turn it on. The WhatsApp group posts stay here to post by hand." />
      <CardBody>
        <ActionForm action={action} className="space-y-4 text-sm">
          <fieldset className="grid gap-2 sm:grid-cols-2">
            {[
              ["recovery", "Recovery emails", "From the opt-in form, every 3 days; stops when they pay"],
              ["buyer", "Buyer emails", "From the payment, Days 1 to 45"],
              ["unlock", "Assessment unlock", "When they finish the unlock module; stops when they book"],
              ["call_booking", "Call booking", "Confirmation, then 24 hours, 1 hour and 5 minutes before the call"],
            ].map(([value, label, help]) => (
              <label key={value} className="flex items-start gap-2 rounded-lg border border-line p-2">
                <input type="checkbox" name="flows" value={value} defaultChecked className="mt-1" />
                <span>
                  <span className="font-medium text-ink">{label}</span>
                  <span className="block text-xs text-muted">{help}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="na-forms">Opt-in form (recovery)</Label>
              <Select id="na-forms" name="formIds" multiple className="h-24">
                {p.forms.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </Select>
              <p className="mt-1 text-xs text-muted">None picked = any form. Ctrl/⌘-click to pick several.</p>
            </div>
            <div className="space-y-3">
              <div>
                <Label htmlFor="na-product">Course product (buyer emails)</Label>
                <Select id="na-product" name="productId" defaultValue="">
                  <option value="">Any payment</option>
                  {p.products.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label htmlFor="na-calendar">Assessment calendar (call booking)</Label>
                <Select id="na-calendar" name="calendarId" defaultValue="">
                  <option value="">Any calendar</option>
                  {p.calendars.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
            <div>
              <Label htmlFor="na-course">Course (assessment unlock)</Label>
              <Select id="na-course" name="courseId" defaultValue="">
                <option value="">Any course</option>
                {p.courses.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="na-module">Module that unlocks the call</Label>
              <Input id="na-module" name="unlockModule" type="number" min={1} max={30} defaultValue={3} />
            </div>
            <div>
              <Label htmlFor="na-wa">WhatsApp messages (unlock and call booking)</Label>
              <Select id="na-wa" name="whatsapp" defaultValue="qr">
                <option value="qr">WhatsApp (QR), any time</option>
                <option value="api">WhatsApp Cloud API (free text: only within 24 hours of their last message)</option>
                <option value="off">Leave them out</option>
              </Select>
            </div>
          </div>
          <p className="text-xs text-muted">
            Uses the generated sequences, not edits made in the text above. Links use {"{{custom_values.landing_page}}"}, community_link, whatsapp_link, weekly_call and assessment_booking_link: any that don&apos;t exist yet are created empty under Custom values, so fill them in before turning the automations on.
          </p>
          <SubmitButton>
            <Workflow className="h-4 w-4" /> Create draft automations
          </SubmitButton>
        </ActionForm>
      </CardBody>
    </Card>
  );
}
