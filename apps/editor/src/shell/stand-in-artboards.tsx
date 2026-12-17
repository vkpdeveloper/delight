import type { ReactNode } from "react";
import type { AgentColorSlot, ArtboardSummary } from "@/data/model";
import { cn } from "@/lib/utils";
import { AgentWrite } from "@/shell/agent-overlays";

/**
 * What the stand-in canvas draws inside each artboard, until the canvas
 * engine renders real documents. Every element that is a layer carries its
 * layer id in data-node-id, so clicking it selects that layer. Sizes are in
 * artboard pixels; the canvas zooms the whole world at once.
 */

export interface ArtboardContentProps {
  artboard: ArtboardSummary;
  /** How many invoice rows the writing agent has placed so far. */
  writtenRows: number;
  writerSlot: AgentColorSlot;
}

export function ArtboardContent({
  artboard,
  writtenRows,
  writerSlot,
}: ArtboardContentProps) {
  switch (artboard.id) {
    case "ab-profile":
      return <ProfileContent />;
    case "ab-billing":
      return (
        <BillingContent writtenRows={writtenRows} writerSlot={writerSlot} />
      );
    case "ab-billing-phone":
      return <BillingPhoneContent />;
    case "ab-specimens":
      return <SpecimensContent />;
    default:
      return (
        <div className="flex h-full items-center justify-center text-(--ab-muted) text-[24px]">
          {artboard.name}
        </div>
      );
  }
}

function Heading({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2
      data-node-id={id}
      className="w-fit font-semibold text-[40px] leading-[48px] tracking-[-0.02em]"
    >
      {children}
    </h2>
  );
}

function MockButton({
  id,
  children,
  wide,
  tone = "primary",
}: {
  id?: string;
  children: ReactNode;
  wide?: boolean;
  tone?: "primary" | "secondary" | "ghost";
}) {
  return (
    <div
      data-node-id={id}
      className={cn(
        "flex h-11 w-fit items-center justify-center rounded-[10px] px-5 font-medium text-[15px]",
        wide && "w-full",
        tone === "primary" && "bg-(--ab-primary) text-(--ab-primary-text)",
        tone === "secondary" &&
          "border border-(--ab-border) bg-(--ab-surface) text-(--ab-text)",
        tone === "ghost" && "text-(--ab-text)",
      )}
    >
      {children}
    </div>
  );
}

function MockField({
  id,
  label,
  value,
}: {
  id: string;
  label: string;
  value: string;
}) {
  return (
    <div data-node-id={id} className="flex flex-col gap-2">
      <span className="font-medium text-[14px]">{label}</span>
      <span className="flex h-11 items-center rounded-[10px] border border-(--ab-border) px-4 text-[15px]">
        {value}
      </span>
    </div>
  );
}

function ProfileContent() {
  return (
    <div className="flex h-full flex-col gap-10 px-24 py-20">
      <header
        data-node-id="profile-header"
        className="flex w-fit flex-col gap-2"
      >
        <Heading id="profile-title">Profile</Heading>
        <p
          data-node-id="profile-subtitle"
          className="w-fit text-(--ab-muted) text-[18px]"
        >
          Choose how you appear to people on Atom.
        </p>
      </header>
      <div
        data-node-id="profile-form"
        className="flex w-[640px] flex-col gap-6 rounded-[16px] border border-(--ab-border) p-8"
      >
        <div
          data-node-id="profile-avatar"
          className="size-20 rounded-full bg-linear-to-br from-[#c7d2fe] to-[#fbcfe8]"
        />
        <MockField id="profile-name" label="Name" value="Avery Chen" />
        <MockField id="profile-email" label="Email" value="avery@atom.dev" />
        <MockButton id="profile-save">Save changes</MockButton>
      </div>
    </div>
  );
}

const INVOICES = [
  { number: "INV-2026-0012", date: "Dec 1, 2026", amount: "$48.00" },
  { number: "INV-2026-0011", date: "Nov 1, 2026", amount: "$48.00" },
  { number: "INV-2026-0010", date: "Oct 1, 2026", amount: "$36.00" },
] as const;

function InvoiceRow({ index }: { index: number }) {
  const invoice = INVOICES[index] ?? INVOICES[0];
  return (
    <div
      data-node-id={`billing-row-${index + 1}`}
      className="grid grid-cols-[1fr_160px_120px_72px] items-center border-(--ab-border) border-t px-6 py-4 text-[15px]"
    >
      <span className="font-medium">{invoice.number}</span>
      <span className="text-(--ab-muted)">{invoice.date}</span>
      <span className="tabular-nums">{invoice.amount}</span>
      <span className="w-fit rounded-full bg-[#dcfce7] px-2.5 py-0.5 font-medium text-(--ab-success) text-[13px]">
        Paid
      </span>
    </div>
  );
}

function BillingContent({
  writtenRows,
  writerSlot,
}: {
  writtenRows: number;
  writerSlot: AgentColorSlot;
}) {
  return (
    <div className="flex h-full flex-col gap-10 px-24 py-20">
      <header data-node-id="billing-header" className="w-fit">
        <Heading id="billing-title">Billing</Heading>
      </header>
      <div
        data-node-id="billing-payment"
        className="flex w-[720px] items-center justify-between rounded-[16px] border border-(--ab-border) p-6"
      >
        <div className="flex items-center gap-4">
          <div className="h-10 w-14 rounded-[8px] bg-linear-to-br from-[#334155] to-[#0f172a]" />
          <div data-node-id="billing-card-label" className="flex flex-col">
            <span className="font-medium text-[16px]">Visa ending in 4242</span>
            <span className="text-(--ab-muted) text-[14px]">Expires 08/28</span>
          </div>
        </div>
        <div
          data-node-id="billing-update"
          className="flex h-11 items-center rounded-[10px] bg-[#1d4ed8] px-5 font-medium text-[15px] text-white"
        >
          Update card
        </div>
      </div>
      <section
        data-node-id="billing-invoices"
        className="flex w-[720px] flex-col overflow-hidden rounded-[16px] border border-(--ab-border)"
      >
        <div className="flex items-center justify-between px-6 py-4">
          <span className="font-semibold text-[17px]">Invoices</span>
          <span className="text-(--ab-muted) text-[14px]">Download all</span>
        </div>
        {INVOICES.slice(0, writtenRows).map((invoice, index) => (
          <AgentWrite key={invoice.number} slot={writerSlot}>
            <InvoiceRow index={index} />
          </AgentWrite>
        ))}
      </section>
    </div>
  );
}

function BillingPhoneContent() {
  return (
    <div className="flex h-full flex-col gap-6 px-5 py-10">
      <h2
        data-node-id="billing-phone-title"
        className="w-fit font-semibold text-[28px] leading-[34px] tracking-[-0.02em]"
      >
        Billing
      </h2>
      <div className="flex flex-col gap-4 rounded-[16px] border border-(--ab-border) p-5">
        <div className="flex items-center gap-3">
          <div className="h-8 w-11 rounded-[6px] bg-linear-to-br from-[#334155] to-[#0f172a]" />
          <div className="flex flex-col">
            <span className="font-medium text-[15px]">Visa ending in 4242</span>
            <span className="text-(--ab-muted) text-[13px]">Expires 08/28</span>
          </div>
        </div>
        <MockButton id="billing-phone-update" wide>
          Update card
        </MockButton>
      </div>
      <div className="flex flex-col rounded-[16px] border border-(--ab-border)">
        {INVOICES.map((invoice, index) => (
          <div
            key={invoice.number}
            className={cn(
              "flex items-center justify-between px-5 py-3.5 text-[14px]",
              index > 0 && "border-(--ab-border) border-t",
            )}
          >
            <span className="font-medium">{invoice.number}</span>
            <span className="tabular-nums">{invoice.amount}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function SpecimensContent() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-6">
      <div
        data-node-id="spec-button"
        className="flex items-center gap-4 rounded-[14px] border border-[#a78bfa] border-dashed p-8"
      >
        <MockButton>
          <span data-node-id="spec-button-label">Primary</span>
        </MockButton>
        <MockButton tone="secondary">Secondary</MockButton>
        <MockButton tone="ghost">Ghost</MockButton>
        <div className="flex h-11 items-center rounded-[10px] bg-[#dc2626] px-5 font-medium text-[15px] text-white">
          Delete
        </div>
      </div>
      <span className="text-(--ab-muted) text-[14px]">Button · 5 variants</span>
    </div>
  );
}
