import { Injectable } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DatabaseClientService } from '../database/database-client.service';
import { authUnavailable, unauthenticated } from './auth.errors';

export const refreshTokenPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.[A-Za-z0-9_-]{43}(?![\s\S])/;
export const maxSessionRotations = 1000;

export interface RefreshSession {
  _id: string;
  accountId: string;
  currentHash: string;
  usedHashes: string[];
  rotations: number;
  createdAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
}

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const generate = (id: string) => `${id}.${randomBytes(32).toString('base64url')}`;

/** One family per document: CAS rotation and revocation need no replica-set transaction. */
@Injectable()
export class RefreshSessionRepository {
  constructor(private readonly database: DatabaseClientService) {}

  private collection() {
    return this.database.getDatabase().collection<RefreshSession>('refresh_sessions', {
      writeConcern: { w: 'majority' }, readPreference: 'primary', timeoutMS: 5000,
    });
  }

  async create(accountId: string, ttlSeconds: number) {
    const id = randomUUID();
    const refreshToken = generate(id);
    const now = new Date();
    const session: RefreshSession = {
      _id: id, accountId, currentHash: hash(refreshToken), usedHashes: [], rotations: 0,
      createdAt: now, expiresAt: new Date(now.getTime() + ttlSeconds * 1000), revokedAt: null,
    };
    try {
      await this.collection().insertOne(session);
    } catch {
      throw authUnavailable();
    }
    return { session, refreshToken };
  }

  async rotate(token: string) {
    if (!refreshTokenPattern.test(token)) throw unauthenticated();
    const id = token.split('.')[0];
    const tokenHash = hash(token);
    const refreshToken = generate(id);
    let session: RefreshSession | null;
    try {
      const collection = this.collection();
      session = await collection.findOneAndUpdate({
        _id: id, currentHash: tokenHash, revokedAt: null,
        expiresAt: { $gt: new Date() }, rotations: { $lt: maxSessionRotations },
      }, {
        $set: { currentHash: hash(refreshToken) },
        $push: { usedHashes: tokenHash }, $inc: { rotations: 1 },
      }, { returnDocument: 'after' });
      if (!session) {
        // Only possession of a real current/used token can revoke a family.
        // A concurrent loser observes its consumed hash and revokes the winner too.
        await collection.updateOne({
          _id: id, revokedAt: null,
          $or: [{ usedHashes: tokenHash }, { currentHash: tokenHash }],
        }, { $set: { revokedAt: new Date() } });
      }
    } catch {
      throw authUnavailable();
    }
    if (!session) throw unauthenticated();
    return { session, refreshToken };
  }

  /** Resolve the account without consuming the token; rotate must recheck the same conditions. */
  async findAccountId(token: string): Promise<string> {
    if (!refreshTokenPattern.test(token)) throw unauthenticated();
    let session: Pick<RefreshSession, 'accountId'> | null;
    try {
      session = await this.collection().findOne<Pick<RefreshSession, 'accountId'>>({
        _id: token.split('.')[0], currentHash: hash(token), revokedAt: null,
        expiresAt: { $gt: new Date() }, rotations: { $lt: maxSessionRotations },
      }, { projection: { _id: 0, accountId: 1 } });
    } catch {
      throw authUnavailable();
    }
    if (!session) {
      // Consumed/expired/capped tokens still revoke only their matching family.
      await this.logout(token);
      throw unauthenticated();
    }
    return session.accountId;
  }

  async logout(token: string): Promise<void> {
    if (!refreshTokenPattern.test(token)) throw unauthenticated();
    const tokenHash = hash(token);
    try {
      await this.collection().updateOne({
        _id: token.split('.')[0], revokedAt: null,
        $or: [{ currentHash: tokenHash }, { usedHashes: tokenHash }],
      }, { $set: { revokedAt: new Date() } });
    } catch {
      throw authUnavailable();
    }
  }

  async revoke(accountId: string, sessionId: string): Promise<void> {
    try {
      await this.collection().updateOne({ _id: sessionId, accountId, revokedAt: null }, {
        $set: { revokedAt: new Date() },
      });
    } catch {
      throw authUnavailable();
    }
  }
}
