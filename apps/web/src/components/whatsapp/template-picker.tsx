"use client";

import type { TemplateChoice } from "@asr/core";
import { fillTemplate } from "@asr/core/whatsapp-template-text";
import { LibraryLinkPicker } from "@/components/library-link-picker";
import { Input, Label, Select } from "@/components/ui";

export type TemplateValue = { name: string; language: string; params: string[]; header: string; urlButtons: { index: number; param: string }[] };

export const emptyTemplateValue: TemplateValue = { name: "", language: "en", params: [], header: "", urlButtons: [] };

/** Picks an approved template and fills its variables (merge fields allowed where `merge` is set). */
export function TemplatePicker({
  templates,
  value,
  onChange,
  disabled,
  merge,
  manageHref,
  idPrefix = "tp",
}: {
  templates: TemplateChoice[];
  value: TemplateValue;
  onChange: (v: TemplateValue) => void;
  disabled?: boolean;
  merge?: boolean;
  manageHref?: string;
  idPrefix?: string;
}) {
  const key = (t: { name: string; language: string }) => `${t.name}|${t.language}`;
  const current = templates.find((t) => key(t) === key(value)) ?? null;
  const pick = (k: string) => {
    const t = templates.find((x) => key(x) === k);
    if (!t) return onChange(emptyTemplateValue);
    onChange({
      name: t.name,
      language: t.language,
      params: Array.from({ length: t.variables }, (_, i) => value.params[i] ?? (merge && i === 0 ? "{{contact.first_name}}" : "")),
      header: t.headerVariable ? value.header : "",
      urlButtons: t.urlButtons.map((b) => ({ index: b.index, param: value.urlButtons.find((x) => x.index === b.index)?.param ?? "" })),
    });
  };
  const hint = merge ? "text or merge fields like {{contact.first_name}}" : undefined;
  return (
    <div className="space-y-3">
      <div>
        <Label htmlFor={`${idPrefix}-tpl`}>Approved template</Label>
        <Select id={`${idPrefix}-tpl`} value={current ? key(current) : value.name ? "__missing" : ""} disabled={disabled} onChange={(e) => pick(e.target.value)}>
          <option value="">Choose…</option>
          {value.name && !current ? <option value="__missing">{value.name} ({value.language}) – not approved or not found</option> : null}
          {templates.map((t) => (
            <option key={t.id} value={key(t)}>
              {t.name} ({t.language})
            </option>
          ))}
        </Select>
        {templates.length === 0 ? (
          <p className="mt-1 text-xs text-muted">
            No approved templates yet.{" "}
            {manageHref ? (
              <a href={manageHref} className="text-brand hover:underline">
                Create one or refresh from Meta
              </a>
            ) : null}
          </p>
        ) : null}
      </div>
      {current ? (
        <>
          {current.headerVariable ? (
            <div>
              <Label htmlFor={`${idPrefix}-h`} hint={hint}>Header value</Label>
              <Input id={`${idPrefix}-h`} value={value.header} disabled={disabled} onChange={(e) => onChange({ ...value, header: e.target.value })} />
            </div>
          ) : null}
          {Array.from({ length: current.variables }, (_, i) => (
            <div key={i}>
              <Label htmlFor={`${idPrefix}-p${i}`} hint={i === 0 ? hint : undefined}>{`{{${i + 1}}}`}</Label>
              <Input
                id={`${idPrefix}-p${i}`}
                value={value.params[i] ?? ""}
                disabled={disabled}
                onChange={(e) => {
                  const params = [...value.params];
                  params[i] = e.target.value;
                  onChange({ ...value, params });
                }}
              />
              <LibraryLinkPicker
                className="mt-1.5"
                disabled={disabled}
                target={() => document.getElementById(`${idPrefix}-p${i}`)}
                label="Link to a Library file"
                ariaLabel={`Link to a Library file in {{${i + 1}}}`}
              />
            </div>
          ))}
          {current.urlButtons.map((b) => (
            <div key={b.index}>
              <Label htmlFor={`${idPrefix}-u${b.index}`} hint={b.url}>{`Link for “${b.text}”`}</Label>
              <Input
                id={`${idPrefix}-u${b.index}`}
                value={value.urlButtons.find((x) => x.index === b.index)?.param ?? ""}
                disabled={disabled}
                onChange={(e) => onChange({ ...value, urlButtons: value.urlButtons.map((x) => (x.index === b.index ? { ...x, param: e.target.value } : x)) })}
              />
            </div>
          ))}
          <div className="rounded-lg bg-[#e5ddd5] p-3">
            <div className="max-w-[300px] whitespace-pre-wrap rounded-lg rounded-tl-none bg-white p-2 text-sm text-[#111] shadow-sm">
              {current.headerText ? <p className="mb-1 font-semibold">{fillTemplate(current.headerText, [value.header])}</p> : null}
              {fillTemplate(current.body, value.params)}
              {current.footer ? <p className="mt-1 text-xs text-[#667781]">{current.footer}</p> : null}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
