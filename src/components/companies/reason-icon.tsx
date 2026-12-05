import { BadgeCheck, Briefcase, Building2, Clock, Layers, MapPin, Radio, UserPlus, Wrench, type LucideIcon } from 'lucide-react';
import type { MatchReason } from '@/lib/database.types';

export const REASON_ICON: Record<MatchReason['kind'], LucideIcon> = {
  industry: Building2,
  role: Briefcase,
  skills: Wrench,
  location: MapPin,
  timing: Clock,
  signal: Radio,
  hiring: UserPlus,
  stage: Layers,
  confidence: BadgeCheck,
};
