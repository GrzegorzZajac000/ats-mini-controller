'use client';

import { Printer } from 'lucide-react';
import Button from '@/ui/Button/Button';

/** "Print or save as PDF": the browser's print dialog (print styles drop the site chrome). */
export default function PrintButton({ label, className }) {
  return <Button variant="ghost" icon={Printer} className={className} onClick={() => window.print()}>{label}</Button>;
}
