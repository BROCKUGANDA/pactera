// Passkey (WebAuthn) authentication — platform passkeys for account access.
// Sessions created here are identical to password sessions (opaque token,
// hashed at rest). Smart Account Kit delegation is NOT used: the kit has no
// completed independent audit (stellar/smart-account-kit SECURITY.md), so
// custody/signing stays with the existing labelled testnet flow.
//
// Challenges are held in a short-lived in-memory map keyed by a random
// challengeId the client echoes back (single-process assumption, 5-minute
// TTL). Multi-instance deployments should move this to Redis shared state.

import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import type {
  RegistrationResponseJSON,
  AuthenticationResponseJSON,
} from "@simplewebauthn/server";
import { prisma } from "@/server/db";
import { env } from "@/server/config";
import { AppError } from "@/server/errors";
import { createSession } from "@/server/auth";
import { randomToken } from "@/server/crypto";

const rpID = () => new URL(env.APP_URL).hostname;
const expectedOrigin = () => new URL(env.APP_URL).origin;

const challenges = new Map<string, { challenge: string; expiresAt: number }>();

function storeChallenge(challenge: string): string {
  const id = randomToken(18);
  const now = Date.now();
  for (const [key, value] of challenges) {
    if (value.expiresAt < now) challenges.delete(key);
  }
  challenges.set(id, { challenge, expiresAt: now + 5 * 60_000 });
  return id;
}

function takeChallenge(id: string): string {
  const entry = challenges.get(id);
  challenges.delete(id);
  if (!entry || entry.expiresAt < Date.now()) {
    throw new AppError("VALIDATION_ERROR", "Passkey challenge expired — please try again");
  }
  return entry.challenge;
}

function transportsJson(transports?: string[]): string {
  return JSON.stringify(transports ?? []);
}

function parseTransports(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json || "[]");
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

export async function passkeyRegistrationOptions(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, name: true },
  });
  if (!user) throw new AppError("NOT_FOUND", "User not found");
  const existing = await prisma.webAuthnCredential.findMany({
    where: { userId },
    select: { credId: true, transports: true },
  });
  const options = await generateRegistrationOptions({
    rpName: "PACTERRA",
    rpID: rpID(),
    userName: user.email,
    userDisplayName: user.name,
    attestationType: "none",
    excludeCredentials: existing.map((c) => ({ id: c.credId, transports: parseTransports(c.transports) })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
  });
  return { options, challengeId: storeChallenge(options.challenge) };
}

export async function verifyPasskeyRegistration(userId: string, challengeId: string, response: RegistrationResponseJSON) {
  const expectedChallenge = takeChallenge(challengeId);
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response,
      expectedChallenge,
      expectedOrigin: expectedOrigin(),
      expectedRPID: rpID(),
      requireUserVerification: false,
    });
  } catch (err) {
    throw new AppError("VALIDATION_ERROR", `Passkey registration verification failed: ${err instanceof Error ? err.message.slice(0, 200) : "invalid response"}`);
  }
  if (!verification.verified || !verification.registrationInfo) {
    throw new AppError("VALIDATION_ERROR", "Passkey registration was not verified");
  }
  const credential = verification.registrationInfo.credential;
  const existing = await prisma.webAuthnCredential.findUnique({ where: { credId: credential.id } });
  if (existing) {
    throw new AppError("CONFLICT", "This passkey is already registered");
  }
  await prisma.webAuthnCredential.create({
    data: {
      userId,
      credId: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString("base64url"),
      counter: credential.counter,
      transports: transportsJson(credential.transports),
    },
  });
  return { credentialId: credential.id };
}

export async function passkeyLoginOptions() {
  const options = await generateAuthenticationOptions({
    rpID: rpID(),
    userVerification: "preferred",
  });
  return { options, challengeId: storeChallenge(options.challenge) };
}

export async function verifyPasskeyLogin(challengeId: string, response: AuthenticationResponseJSON) {
  const expectedChallenge = takeChallenge(challengeId);
  const credentialRow = await prisma.webAuthnCredential.findUnique({
    where: { credId: response.id },
    include: { user: { include: { memberships: { where: { status: "ACTIVE" }, take: 1 } } } },
  });
  if (!credentialRow) {
    throw new AppError("VALIDATION_ERROR", "Passkey assertion was not verified");
  }
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: expectedOrigin(),
      expectedRPID: rpID(),
      requireUserVerification: false,
      credential: {
        id: credentialRow.credId,
        publicKey: new Uint8Array(Buffer.from(credentialRow.publicKey, "base64url")),
        counter: credentialRow.counter,
        transports: parseTransports(credentialRow.transports),
      },
    });
  } catch (err) {
    throw new AppError("VALIDATION_ERROR", `Passkey sign-in verification failed: ${err instanceof Error ? err.message.slice(0, 200) : "invalid response"}`);
  }
  if (!verification.verified) {
    throw new AppError("VALIDATION_ERROR", "Passkey assertion was not verified");
  }
  await prisma.webAuthnCredential.update({
    where: { id: credentialRow.id },
    data: { counter: verification.authenticationInfo.newCounter },
  });
  const orgId = credentialRow.user.memberships[0]?.orgId ?? "";
  const session = await createSession(credentialRow.userId, orgId);
  return { token: session.token, userId: credentialRow.userId };
}
