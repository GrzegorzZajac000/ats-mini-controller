import AppFooter from '@/shell/AppFooter/AppFooter';
import BottomBar from '@/shell/BottomBar/BottomBar';
import ShellDialogs from '@/shell/ShellDialogs/ShellDialogs';

// The site footer of this build: the redesign's AppFooter, plus what belongs
// to every page: the mobile BottomBar (and its More sheet) and the Help
// menu's dialogs.
export default function SiteFooter() {
  return (
    <>
      <AppFooter />
      <BottomBar />
      <ShellDialogs />
    </>
  );
}
