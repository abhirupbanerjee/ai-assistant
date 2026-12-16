import { CalendarCheck, CodeXml, Globe, MessageSquareText } from 'lucide-react';

export const destinations = [
  { name: 'Chat', path: '/chat', icon: MessageSquareText, color: 'text-blue-700',
    active: 'border-blue-500 bg-blue-50 text-blue-800', tint: 'from-blue-50 hover:border-blue-400' },
  { name: 'Champ', path: '/champ', icon: CalendarCheck, color: 'text-teal-700',
    active: 'border-teal-500 bg-teal-50 text-teal-900', tint: 'from-teal-50 hover:border-teal-500' },
  { name: 'Dev', path: '/dev', icon: CodeXml, color: 'text-violet-700',
    active: 'border-violet-500 bg-violet-50 text-violet-900', tint: 'from-violet-50 hover:border-violet-400' },
  { name: 'Sites', path: '/sites', icon: Globe, color: 'text-amber-800',
    active: 'border-amber-500 bg-amber-50 text-amber-900', tint: 'from-amber-50 hover:border-amber-400' },
] as const;
