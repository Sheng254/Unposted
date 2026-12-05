import { Building2, Home, Send, Settings, UserRound, type LucideIcon } from 'lucide-react';

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  shortcut: string;
}

export const NAV_ITEMS: NavItem[] = [
  { href: '/today', label: 'Today', icon: Home, shortcut: 'G T' },
  { href: '/companies', label: 'Companies', icon: Building2, shortcut: 'G C' },
  { href: '/outreach', label: 'Outreach', icon: Send, shortcut: 'G O' },
  { href: '/profile', label: 'Profile', icon: UserRound, shortcut: 'G P' },
  { href: '/settings', label: 'Settings', icon: Settings, shortcut: 'G S' },
];
