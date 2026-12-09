"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/use-auth";
import { useBellCounts } from "@/adapto/inbox/unread-count-context";
import { useSidebarCollapsed } from "@/adapto/layout/use-sidebar-collapsed";
import { useOpenErrorCount } from "@/adapto/system-errors/use-open-error-count";
import { useOpenTaskCount } from "@/adapto/tasks/hooks/use-open-task-count";
import { useInstagramPendingCount } from "@/adapto/instagram/hooks/use-instagram-unread";
import { useEntitlements } from "@/adapto/entitlements/context";
import type { ModuleKey } from "@/adapto/entitlements/modules";
import {
  formatUnreadBadge,
  shouldShowUnreadIndicator,
} from "@/adapto/inbox/unread-summary";
import {
  AlertTriangle,
  Bell,
  Bot,
  CalendarDays,
  Camera,
  Crown,
  GitBranch,
  LayoutDashboard,
  ListChecks,
  LogOut,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Phone,
  Radio,
  BarChart3,
  Settings,
  Shield,
  User,
  UserCog,
  Users,
  UsersRound,
  Workflow,
  X,
  Zap,
} from "lucide-react";
import type { AccountRole } from "@/lib/auth/roles";

// Per-role chip metadata used in the sidebar's account strip + the
// Members tab roster. Keeping this near both consumers in a single
// place avoids drift between the two surfaces — when a designer
// wants to recolour "agent" rows, this is the one diff.
const ROLE_CHIP: Record<
  AccountRole,
  { icon: typeof Crown; labelKey: string; className: string }
> = {
  owner: {
    icon: Crown,
    labelKey: "roleOwner",
    // Amber: scarce, immutable, "the boss" — gets visual emphasis.
    className:
      "border-amber-500/40 bg-amber-500/10 text-amber-300",
  },
  admin: {
    icon: Shield,
    labelKey: "roleAdmin",
    // Primary-tinted: significant but not as scarce as owner.
    className:
      "border-primary/40 bg-primary/10 text-primary",
  },
  agent: {
    icon: UserCog,
    labelKey: "roleAgent",
    // Neutral slate: the operational default.
    className:
      "border-border bg-muted text-foreground",
  },
  viewer: {
    icon: User,
    labelKey: "roleViewer",
    // Muted slate: read-only role; visually quieter than agent.
    className:
      "border-border bg-card text-muted-foreground",
  },
};
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface NavItem {
  href: string;
  labelKey: string;
  icon: typeof LayoutDashboard;
  /**
   * When true, the nav row renders a small "Beta" chip after the label.
   * Purely informational — doesn't affect routing or access.
   */
  beta?: boolean;
  /** Módulo opcional exigido pelo plano/overrides da instituição. */
  module?: ModuleKey;
}

const navItems: NavItem[] = [
  { href: "/dashboard", labelKey: "dashboard", icon: LayoutDashboard },
  { href: "/inbox", labelKey: "inbox", icon: MessageSquare },
  { href: "/instagram", labelKey: "instagram", icon: Camera },
  { href: "/notifications", labelKey: "notifications", icon: Bell },
  // Histórico de ligações. Não recebe `module` de propósito: ligações são
  // core do canal WhatsApp, e esconder a seção de um plano básico deixaria
  // chamadas registradas sem lugar nenhum para consultar.
  { href: "/calls", labelKey: "calls", icon: Phone },
  { href: "/contacts", labelKey: "contacts", icon: Users },
  { href: "/tasks", labelKey: "tasks", icon: ListChecks },
  { href: "/agenda", labelKey: "agenda", icon: CalendarDays },
  { href: "/pipelines", labelKey: "pipelines", icon: GitBranch, module: "pipelines" },
  // Relatórios do funil: não é módulo separado de propósito — quem
  // enxerga o Kanban precisa enxergar o histórico dele. Herda o gate
  // de `pipelines` (ver ROUTE_MODULE_PREFIXES).
  { href: "/reports", labelKey: "reports", icon: BarChart3, module: "pipelines" },
  { href: "/broadcasts", labelKey: "broadcasts", icon: Radio, module: "broadcasts" },
  { href: "/automations", labelKey: "automations", icon: Zap, module: "automations" },
  { href: "/flows", labelKey: "flows", icon: Workflow, beta: true, module: "flows" },
  { href: "/agents", labelKey: "aiAgents", icon: Bot, module: "ai_agents" },
];

const bottomNavItems = [
  { href: "/errors", labelKey: "errors", icon: AlertTriangle, adminOnly: true },
  { href: "/settings", labelKey: "settings", icon: Settings, adminOnly: false },
];

interface SidebarProps {
  /** Controlled on mobile by the Header's hamburger button. Ignored on lg+. */
  open?: boolean;
  onClose?: () => void;
}

import { useTranslations } from "next-intl";

export function Sidebar({ open = false, onClose }: SidebarProps) {
  const t = useTranslations("Sidebar");
  const pathname = usePathname();
  const { profile, profileLoading, account, accountRole, signOut } = useAuth();
  const { unreadConversations: totalUnread, unreadNotifications } =
    useBellCounts();
  const openErrors = useOpenErrorCount(accountRole);
  const openTasks = useOpenTaskCount();
  const pendingInstagram = useInstagramPendingCount();
  const { hasModule } = useEntitlements();
  const { collapsed, toggle: toggleCollapsed } = useSidebarCollapsed();
  // Only surface the account-name strip when it actually carries
  // information. A solo user's personal account is named after them
  // (the 017 signup trigger seeds it from `full_name`), so showing it
  // here would just duplicate the user name in the footer below. Once
  // the account is renamed or the user joins a shared account, the
  // name diverges and the strip becomes meaningful — that's the signal
  // we gate on. Wait for the profile fetch to settle first, otherwise
  // the strip flashes in once the row resolves (a layout jump).
  const showAccountStrip =
    !profileLoading &&
    !!account?.name &&
    account.name !== profile?.full_name;

  // Close the drawer when route changes — users opened it to navigate,
  // so once they pick a destination the drawer should get out of the way.
  useEffect(() => {
    onClose?.();
    // Only pathname drives this — onClose identity doesn't need to re-run it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  // Lock body scroll and allow Escape to close while the drawer is open on
  // mobile. No-ops on desktop because the sidebar isn't positioned there.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  return (
    <>
      {/* Backdrop — only exists on mobile and only when open. Clicking
          it closes the drawer. Hidden from lg+ since the sidebar is
          part of the main flex row there. */}
      <button
        type="button"
        aria-label={t("closeMenu")}
        onClick={onClose}
        className={cn(
          "fixed inset-0 z-30 bg-background/70 backdrop-blur-sm transition-opacity lg:hidden",
          open
            ? "pointer-events-auto opacity-100"
            : "pointer-events-none opacity-0",
        )}
      />

      <aside
        className={cn(
          // Mobile: fixed drawer that slides in from the left.
          "fixed inset-y-0 left-0 z-40 flex h-full w-64 flex-col border-r border-border bg-card",
          "transition-transform duration-200 ease-out will-change-transform",
          open ? "translate-x-0" : "-translate-x-full",
          // Desktop: static, always visible — reset all the mobile framing.
          // Colapsado, vira uma faixa de ícones: libera ~176px para a inbox,
          // que é onde o painel do contato competia com a conversa.
          collapsed
            ? "lg:static lg:z-0 lg:w-16 lg:translate-x-0 lg:transition-none"
            : "lg:static lg:z-0 lg:w-60 lg:translate-x-0 lg:transition-none",
        )}
        aria-label={t("primaryNav")}
        // No mobile o drawer é `fixed inset-y-0`, ou seja, encosta nas
        // bordas físicas da tela. O último item da lista e o rodapé de
        // conta ficavam sob o indicador de home do iPhone / barra de
        // gestos do Android. `env()` vale 0 no desktop.
        style={{
          paddingBottom: "env(safe-area-inset-bottom, 0px)",
          paddingLeft: "env(safe-area-inset-left, 0px)",
        }}
      >
        {/* Logo row. On mobile we put a close button here; on desktop it is
            the collapse toggle instead. */}
        <div
          className={cn(
            "flex h-14 shrink-0 items-center gap-2 border-b border-border px-4",
            collapsed ? "lg:justify-center lg:px-2" : "justify-between"
          )}
        >
          <Link
            href="/dashboard"
            className={cn("flex items-center gap-2", collapsed && "lg:hidden")}
          >
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <MessageSquare className="h-4 w-4" />
            </div>
            <span
              className={cn(
                "text-sm font-semibold text-foreground",
                collapsed && "lg:hidden"
              )}
            >
              {t("title")}
            </span>
          </Link>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("closeMenu")}
            className="flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
          >
            <X className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label={collapsed ? t("expandMenu") : t("collapseMenu")}
            aria-expanded={!collapsed}
            title={collapsed ? t("expandMenu") : t("collapseMenu")}
            className={cn(
              // Colapsado, o logo some e este botão fica sozinho — é o
              // caminho de volta. Escondê-lo junto com os rótulos deixaria
              // o menu preso sem como reabrir.
              "hidden h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground lg:flex",
              collapsed && "lg:mx-auto"
            )}
          >
            {collapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
        </div>

        {/* Main navigation */}
        <nav className="flex-1 overflow-y-auto px-3 py-4">
          <ul className="flex flex-col gap-1">
            {navItems
              .filter((item) => !item.module || hasModule(item.module))
              .map((item) => {
              const isActive =
                pathname === item.href ||
                (item.href !== "/dashboard" && pathname.startsWith(item.href));

              // O indicador NÃO some quando a seção está ativa. Antes ele
              // exigia `!isActive`, então desaparecia exatamente quando o
              // usuário navegava para o inbox para procurar as não-lidas.
              // A regra (com testes) está em
              // src/adapto/inbox/unread-summary.ts.
              const isInboxItem = item.href === "/inbox";
              const showUnreadDot =
                isInboxItem &&
                shouldShowUnreadIndicator({
                  total: totalUnread,
                  isActiveSection: isActive,
                });
              const unreadBadge = isInboxItem
                ? formatUnreadBadge(totalUnread)
                : null;

              // Unlike the inbox dot, the notifications count stays visible
              // even while the page is active — it reflects unread state
              // (cleared by marking notifications read), not "currently
              // viewing this section".
              const showNotificationBadge =
                item.href === "/notifications" && unreadNotifications > 0;

              const showTaskBadge = item.href === "/tasks" && openTasks > 0;
              const showInstagramBadge =
                item.href === "/instagram" && pendingInstagram > 0;

              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    className={cn(
                      // Taller on mobile so fingers can hit the row reliably (≥44px).
                      "flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors lg:py-2",
                      isActive
                        ? "bg-primary/10 text-primary"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                  >
                    <item.icon className="h-4 w-4 shrink-0" />
                    <span
                      className={cn("flex-1", collapsed && "lg:hidden")}
                      title={collapsed ? t(item.labelKey as string) : undefined}
                    >
                      {t(item.labelKey as string)}
                    </span>
                    {item.beta && (
                      <span
                        aria-label={t("beta")}
                        className="rounded-full border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-amber-300"
                      >
                        {t("beta")}
                      </span>
                    )}
                    {showUnreadDot && (
                      <span
                        aria-label={t("unreadConversations", { count: totalUnread })}
                        className="flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground"
                      >
                        {unreadBadge}
                      </span>
                    )}
                    {showNotificationBadge && (
                      <span
                        aria-label={t("unreadNotifications", { count: unreadNotifications })}
                        className="flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground"
                      >
                        {unreadNotifications > 9 ? "9+" : unreadNotifications}
                      </span>
                    )}
                    {showTaskBadge && (
                      <span
                        aria-label={t("pendingTasks", { count: openTasks })}
                        className="flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground"
                      >
                        {openTasks > 99 ? "99+" : openTasks}
                      </span>
                    )}
                    {showInstagramBadge && (
                      <span
                        aria-label={t("pendingInstagram", { count: pendingInstagram })}
                        className="flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground"
                      >
                        {pendingInstagram > 99 ? "99+" : pendingInstagram}
                      </span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>

          <div className="my-4 border-t border-border" />

          <ul className="flex flex-col gap-1">
            {bottomNavItems
              .filter(
                (item) =>
                  !item.adminOnly ||
                  accountRole === "owner" ||
                  accountRole === "admin",
              )
              .map((item) => {
                const isActive = pathname.startsWith(item.href);
                const showErrorBadge = item.href === "/errors" && openErrors > 0;
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      className={cn(
                        "flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors lg:py-2",
                        isActive
                          ? "bg-primary/10 text-primary"
                          : "text-muted-foreground hover:bg-muted hover:text-foreground",
                      )}
                    >
                      <item.icon className="h-4 w-4 shrink-0" />
                      <span className={cn("flex-1", collapsed && "lg:hidden")}>
                        {t(item.labelKey as string)}
                      </span>
                      {showErrorBadge && (
                        <span
                          aria-label={t("openErrors", { count: openErrors })}
                          className="flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold text-destructive-foreground"
                        >
                          {openErrors > 9 ? "9+" : openErrors}
                        </span>
                      )}
                    </Link>
                  </li>
                );
              })}
          </ul>
        </nav>

        {/* User section */}
        {/* No modo recolhido a barra tem 64px. O bloco de conta (nome da
            conta + chip de papel + e-mail) não cabe nisso: o chip tem
            `shrink-0` e vazava ~98px sobre a inbox, flutuando por cima da
            lista de conversas. Aqui o padding também encolhe, senão restam
            só 40px úteis. */}
        <div
          className={cn(
            "shrink-0 border-t border-border",
            // `overflow-hidden` é a rede de segurança: mesmo que algo aqui
            // dentro não caiba (nome de conta longo, papel traduzido numa
            // palavra enorme como no alemão), ele é cortado dentro da
            // barra em vez de flutuar sobre a lista de conversas.
            "overflow-hidden",
            collapsed ? "lg:px-1.5 lg:py-3" : "p-3",
          )}
        >
          {/* Account name display — surfaced only when the account
              name differs from the user's own name (see
              `showAccountStrip`). For a default solo account the two
              match, so we hide it to avoid duplicating the user name
              below; for renamed or shared accounts it tells the user
              which account they're acting in. */}
          {showAccountStrip && account?.name ? (
            <div
              className={cn(
                "mb-2 flex items-center gap-2 px-3 text-xs text-muted-foreground",
                // Recolhida, esta faixa não tem como caber: o nome da conta
                // e o chip somam mais que os 64px da barra. Esconder é a
                // única opção honesta — truncar o chip o deixaria ilegível
                // ("PROPR…"), e ele existe justamente para ser lido.
                collapsed && "lg:hidden",
              )}
            >
              <UsersRound className="size-3.5 shrink-0" />
              {/* `title=` exposes the full name on hover when it
                  gets truncated (long account names + narrow
                  sidebars). Cheap a11y win. */}
              <span className="truncate" title={account.name}>
                {account.name}
              </span>
              {accountRole ? (
                // Always render the chip — owners used to be
                // invisible here, which made them indistinguishable
                // from admins at a glance. Now everyone sees their
                // role (with a colour cue) regardless of tier.
                (() => {
                  const meta = ROLE_CHIP[accountRole];
                  const Icon = meta.icon;
                  return (
                    <span
                      className={`ml-auto inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider ${meta.className}`}
                    >
                      <Icon className="size-3" />
                      {t(meta.labelKey as string)}
                    </span>
                  );
                })()
              ) : null}
            </div>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(
                "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-muted/60 focus:bg-muted/60 focus:outline-none data-popup-open:bg-muted/60",
                // Recolhida: só o avatar, centralizado. TODAS as classes
                // levam o prefixo `lg:` de propósito — no mobile a barra é
                // um drawer de 256px (sempre expandido), e sem o prefixo o
                // rodapé do drawer perderia o padding e o espaço entre
                // avatar e nome.
                collapsed && "lg:justify-center lg:gap-0 lg:px-0",
              )}
              // O nome acessível continua existindo mesmo sem o texto
              // visível; recolher não pode custar o rótulo para leitor de
              // tela.
              aria-label={profile?.full_name ?? t("defaultUser")}
            >
              <Avatar className="size-8 shrink-0">
                {profile?.avatar_url ? (
                  <AvatarImage
                    src={profile.avatar_url}
                    alt={profile.full_name ?? t("defaultAvatar")}
                  />
                ) : null}
                <AvatarFallback className="bg-primary/10 text-sm font-medium text-primary">
                  {profile?.full_name?.charAt(0)?.toUpperCase() ??
                    profile?.email?.charAt(0)?.toUpperCase() ??
                    "U"}
                </AvatarFallback>
              </Avatar>
              <div className={cn("min-w-0 flex-1", collapsed && "lg:hidden")}>
                <p className="truncate text-sm font-medium text-foreground">
                  {profile?.full_name ?? t("defaultUser")}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {profile?.email ?? ""}
                </p>
              </div>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              side="top"
              sideOffset={6}
              className="min-w-56 bg-popover text-popover-foreground ring-border"
            >
              <DropdownMenuItem
                render={
                  <Link
                    href="/settings?tab=profile"
                    onClick={onClose}
                    className="text-popover-foreground focus:bg-accent focus:text-accent-foreground"
                  />
                }
              >
                <User className="size-4" />
                {t("menuProfile")}
              </DropdownMenuItem>
              <DropdownMenuItem
                render={
                  <Link
                    href="/settings"
                    onClick={onClose}
                    className="text-popover-foreground focus:bg-accent focus:text-accent-foreground"
                  />
                }
              >
                <Settings className="size-4" />
                {t("menuSettings")}
              </DropdownMenuItem>
              <DropdownMenuSeparator className="bg-border" />
              <DropdownMenuItem
                onClick={signOut}
                className="text-popover-foreground focus:bg-accent focus:text-accent-foreground"
              >
                <LogOut className="size-4" />
                {t("menuSignOut")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </aside>
    </>
  );
}
