"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Search, User, X, Loader2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { AgendaContactSummary } from "../types";

interface ContactPickerProps {
  value: AgendaContactSummary | null;
  onChange: (contact: AgendaContactSummary | null) => void;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
}

export function ContactPicker({
  value,
  onChange,
  placeholder = "Buscar contato por nome ou telefone...",
  disabled = false,
}: ContactPickerProps) {
  const { accountId } = useAuth();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<AgendaContactSummary[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!accountId || !open || disabled) return;
    let cancelled = false;

    const timer = setTimeout(async () => {
      setLoading(true);
      const supabase = createClient();
      const trimmed = query.trim();

      let req = supabase
        .from("contacts")
        .select("id, name, phone, wa_username, avatar_url")
        .eq("account_id", accountId)
        .order("updated_at", { ascending: false })
        .limit(12);

      if (trimmed) {
        const safe = trimmed.replace(/[,%()]/g, "");
        req = req.or(`name.ilike.%${safe}%,phone.ilike.%${safe}%`);
      }

      const { data } = await req;
      if (!cancelled) {
        setResults((data ?? []) as AgendaContactSummary[]);
        setLoading(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [accountId, query, open, disabled]);

  if (value) {
    const label = value.name || value.phone || value.wa_username || "Contato";
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
            {label.charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">{label}</p>
            {value.name && value.phone ? (
              <p className="truncate text-[11px] text-muted-foreground">
                {value.phone}
              </p>
            ) : null}
          </div>
        </div>
        {!disabled ? (
          <button
            type="button"
            onClick={() => {
              onChange(null);
              setQuery("");
            }}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Remover contato"
          >
            <X className="h-4 w-4" />
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="relative">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          disabled={disabled}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            // Pequeno atraso para permitir o clique no item da lista
            setTimeout(() => setOpen(false), 160);
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          placeholder={placeholder}
          className="pl-9"
        />
      </div>

      {open && !disabled ? (
        <div className="absolute left-0 right-0 top-full z-50 mt-1 max-h-56 overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-lg">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-4 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Buscando contatos...
            </div>
          ) : results.length === 0 ? (
            <p className="py-4 text-center text-xs text-muted-foreground">
              Nenhum contato encontrado.
            </p>
          ) : (
            results.map((c) => {
              const label = c.name || c.phone || c.wa_username || "Sem nome";
              return (
                <button
                  key={c.id}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onChange(c);
                    setOpen(false);
                  }}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm transition-colors hover:bg-muted",
                  )}
                >
                  <User className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-foreground">{label}</p>
                    {c.name && c.phone ? (
                      <p className="truncate text-[11px] text-muted-foreground">
                        {c.phone}
                      </p>
                    ) : null}
                  </div>
                </button>
              );
            })
          )}
        </div>
      ) : null}
    </div>
  );
}
