// Auth repository: all Drizzle queries for users + sessions.
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db, notificationPreferences, sessions, users } from '@ticketrush/db';

export interface CreateUserData {
  email: string;
  fullName: string;
  passwordHash: string;
}

export async function insertUserWithPreferences(data: CreateUserData) {
  return db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({
        email: data.email,
        fullName: data.fullName,
        passwordHash: data.passwordHash,
      })
      .returning();
    if (!user) throw new Error('insertUserWithPreferences: no row returned');
    await tx.insert(notificationPreferences).values({ userId: user.id });
    return user;
  });
}

export async function findActiveUserByEmail(email: string) {
  const [user] = await db
    .select()
    .from(users)
    .where(and(sql`LOWER(${users.email}) = LOWER(${email})`, isNull(users.deletedAt)))
    .limit(1);
  return user ?? null;
}

export interface SessionInsertData {
  userId: string;
  tokenHash: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  expiresAt: Date;
}

export async function insertSession(data: SessionInsertData) {
  const [session] = await db
    .insert(sessions)
    .values({
      userId: data.userId,
      tokenHash: data.tokenHash,
      ipAddress: data.ipAddress ?? null,
      userAgent: data.userAgent ?? null,
      expiresAt: data.expiresAt,
    })
    .returning();
  if (!session) throw new Error('insertSession: no row returned');
  return session;
}

export async function findSessionWithUser(tokenHash: string) {
  const [row] = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, tokenHash), isNull(sessions.revokedAt)))
    .limit(1);
  return row ?? null;
}

export async function revokeSession(tokenHash: string) {
  const [updated] = await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.tokenHash, tokenHash), isNull(sessions.revokedAt)))
    .returning();
  return updated ?? null;
}

export async function extendSession(tokenHash: string, expiresAt: Date) {
  await db.update(sessions).set({ expiresAt }).where(eq(sessions.tokenHash, tokenHash));
}
