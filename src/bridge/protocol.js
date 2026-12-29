// Remote bridge protocol constants, shared by the host page, the guest page
// and the BridgeRoom Durable Object. Every number here is a design decision of
// the protocol: host, guest and server must change together.
// Relative imports only (worker.ts loads this file).
import { randomBytes, toBase64url } from './bytes.js';

/** Bumped on any incompatible change; host refuses a different guest version. */
export const PROTOCOL_VERSION = 1;

export const ROOM_ID_BYTES = 16;
export const ROOM_ID_RE = /^[A-Za-z0-9_-]{22}$/;
export const HOST_TOKEN_BYTES = 32;

export const MAX_GUESTS = 10;
export const HOST_GRACE_MS = 2 * 60 * 1000;
export const HANDSHAKE_TIMEOUT_MS = 20 * 1000;
export const JOINS_PER_MINUTE = 30;
export const LEASE_IDLE_MS = 2 * 60 * 1000;
export const INTENTS_PER_SECOND = 10;
export const MAX_INVALID_MESSAGES = 20;

/** 75% of the radio's 0–63 volume range, set before sharing and locked. */
export const SHARE_VOLUME = 47;

export const PASSWORD_MIN_LENGTH = 16;
export const PASSWORD_MAX_LENGTH = 128;

/** Signaling WebSocket frames (DO in and out). SDP-carrying ones may be large. */
export const MAX_SIGNAL_BYTES = 64 * 1024;
export const MAX_SMALL_SIGNAL_BYTES = 1024;
/** One `ctl` DataChannel message. */
export const MAX_CTL_BYTES = 16 * 1024;

/**
 * TURN credential lifetimes, in seconds (the API allows up to 48 h). Short on
 * purpose: a room hands the host's credentials to whoever opens it, before any
 * password is checked, so their lifetime bounds what a stranger gets. The host
 * renews them while sharing (hostSession.js).
 */
export const TURN_TTL_HOST = 60 * 60;
export const TURN_TTL_GUEST = 2 * 60 * 60;
export const TURN_TTL_MIN = 60;
export const TURN_TTL_MAX = 2 * 60 * 60;

/** CPace channel identifier prefix; the room id follows it. */
export const CPACE_CI_LABEL = 'ats-mini-bridge/v1';

/** Guest ICE servers (guest TURN is the fallback); here so the guest page does not load the TURN-minting module. */
export const STUN_ONLY = Object.freeze([Object.freeze({ urls: Object.freeze(['stun:stun.cloudflare.com:3478']) })]);

export const isRoomId = value => typeof value === 'string' && ROOM_ID_RE.test(value);
export const newRoomId = () => toBase64url(randomBytes(ROOM_ID_BYTES));
export const newHostToken = () => toBase64url(randomBytes(HOST_TOKEN_BYTES));
