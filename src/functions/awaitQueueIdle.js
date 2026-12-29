import commandQueue from '@/class/CommandQueue';
import serialService from '@/services/SerialService';
import { PACED_MAX_PENDING } from '@/services/transports/writePacer';

// How long a write that bypasses CommandQueue (a tune's F, a Monster `*N`
// recall) waits for presses still queued: the queue's own spacing drains in
// well under a second, a paced firmware's (Berndt) backlog is at most
// PACED_MAX_PENDING gaps. Past that the write goes ahead anyway: a write that
// never returns or a held key must not freeze it.
const QUEUE_IDLE_BASE_MS = 2000;

export default function awaitQueueIdle() {
  return commandQueue.idle(QUEUE_IDLE_BASE_MS + PACED_MAX_PENDING * (serialService.commandGapMs || 0));
}
