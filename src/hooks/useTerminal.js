'use client';
import { useState, useRef, useEffect, useCallback } from 'react';
import eventBus from '@/class/EventBus';
import config from '@/const/config';

// How close to the bottom (px) the terminal must be for auto-scroll to kick
// in — far enough away means the user scrolled up to read history.
const AUTOSCROLL_THRESHOLD_PX = 150;

export default function useTerminal() {
  const [logs, setLogs] = useState([]);
  const terminalRef = useRef(null);
  // Mirror of `logs` for export — reading state inside a setState updater
  // (the previous trick) runs the side effect twice in dev StrictMode.
  const logsRef = useRef(logs);
  useEffect(() => { logsRef.current = logs; }, [logs]);
  // Monotonic id so list keys stay stable once the sliding window
  // (maxLogEntries slice) starts dropping entries from the front.
  const nextLogId = useRef(0);

  const addLog = useCallback(message => {
    const id = nextLogId.current++;
    setLogs(prev => {
      const newLog = { id, text: `[${new Date().toLocaleTimeString()}] ${message}` };
      const updated = [...prev, newLog];
      if (updated.length > config.terminal.maxLogEntries) {
        return updated.slice(-config.terminal.maxLogEntries);
      }
      return updated;
    });
    setTimeout(() => {
      const el = terminalRef.current;
      if (!el) return;
      // Only follow the tail when the user is already pinned to the bottom;
      // otherwise incoming logs would make reading history impossible.
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (distanceFromBottom < AUTOSCROLL_THRESHOLD_PX) {
        el.scrollTop = el.scrollHeight;
      }
    }, config.terminal.autoScrollDelay);
  }, []);

  useEffect(() => {
    const handleLog = ({ message }) => addLog(message);
    eventBus.on('addLog', handleLog);
    return () => eventBus.off('addLog', handleLog);
  }, [addLog]);

  const clearLogs = useCallback(() => setLogs([]), []);

  const exportLogs = useCallback(() => {
    const current = logsRef.current;
    if (current.length === 0) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const blob = new Blob([current.map(l => l.text).join('\n')], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ats-mini-terminal-${stamp}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  }, []);

  return { logs, terminalRef, clearLogs, exportLogs };
}
