import { randomBytes } from 'node:crypto';

import { isTimezone } from '../../public/time.js';
import * as auth from '../auth.js';
import { HttpError } from '../errors.js';

const MAX_BUSINESSES = 20;

/** Бизнесы и права на них. Этим пользуются все остальные модули. @param {import('../schema.js').Db} db */
export function createBusinesses(db) {
  const addAdmin = (businessId, user, firstName, lastName) =>
    db
      .prepare('INSERT INTO business_admins VALUES (?,?,?,?) ON CONFLICT DO NOTHING')
      .run(businessId, user.id, firstName, lastName);

  function create(owner, name, timezone) {
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM businesses WHERE owner_id = ?').get(owner.id);
    if (n >= MAX_BUSINESSES) {
      throw new HttpError(409, `У одного владельца может быть не больше ${MAX_BUSINESSES} бизнесов`);
    }
    const { id, slug } = db
      .prepare(
        'INSERT INTO businesses (owner_id, slug, name, timezone, webhook_secret) VALUES (?,?,?,?,?) RETURNING id, slug',
      )
      .get(
        owner.id,
        randomBytes(6).toString('base64url'),
        name,
        isTimezone(timezone) ? timezone : 'Europe/Moscow',
        randomBytes(24).toString('base64url'),
      );
    addAdmin(id, owner, owner.first_name, owner.last_name);
    return slug;
  }

  return {
    addAdmin,
    create,
    ensureFirst(owner, name, timezone) {
      if (!db.prepare('SELECT 1 AS x FROM businesses WHERE owner_id = ?').get(owner.id)) create(owner, name, timezone);
    },
    /** Бизнесы, которыми управляет пользователь: сначала собственные. */
    managedBy: (userId) =>
      db
        .prepare(
          `SELECT b.* FROM business_admins a JOIN businesses b ON b.id = a.business_id
           WHERE a.user_id = ? ORDER BY b.owner_id = a.user_id DESC, b.id`,
        )
        .all(userId),
    bySlug(slug) {
      const business = db.prepare('SELECT * FROM businesses WHERE slug = ?').get(slug);
      if (!business) throw new HttpError(404, 'Страница не найдена');
      return business;
    },
    admins: (business) =>
      db
        .prepare(
          `SELECT a.user_id AS id, a.first_name AS firstName, a.last_name AS lastName, u.phone, a.user_id = ? AS isOwner
           FROM business_admins a JOIN users u ON u.id = a.user_id
           WHERE a.business_id = ? ORDER BY isOwner DESC, a.rowid`,
        )
        .all(business.owner_id, business.id)
        .map((a) => ({ ...a, isOwner: Boolean(a.isOwner) })),
  };
}

/** Модуль «Бизнес»: создание, настройки и команда. @type {import('../app.js').Module} */
export const business = ({ db, businesses, access, owner }) => ({
  routes: [
    [
      'POST',
      /^\/api\/admin\/businesses$/,
      (context) => {
        access(context); // новый бизнес добавляет тот, кто уже ведёт хотя бы один
        const name = auth.requireName(context.body.name, 'название бизнеса');
        return { slug: db.transaction(() => businesses.create(context.user, name, context.body.timezone)) };
      },
    ],
    [
      'PUT',
      /^\/api\/admin\/business$/,
      (context) => {
        const { id } = owner(context);
        const name = auth.requireName(context.body.name, 'название бизнеса');
        if (!isTimezone(context.body.timezone)) throw new HttpError(400, 'Неизвестный часовой пояс');
        db.prepare('UPDATE businesses SET name = ?, timezone = ? WHERE id = ?').run(name, context.body.timezone, id);
        return { ok: true };
      },
    ],
    [
      'POST',
      /^\/api\/admin\/admins$/,
      (context) => {
        const { id } = owner(context);
        const person = auth.personFrom(context.body);
        db.transaction(() => {
          businesses.addAdmin(id, auth.invitedUser(db, person, context.now), person.firstName, person.lastName);
        });
        return { ok: true };
      },
    ],
    [
      'POST',
      /^\/api\/admin\/admins\/(\d+)\/remove$/,
      (context) => {
        const { id, owner_id: ownerId } = owner(context);
        const userId = Number(context.params[0]);
        if (userId === ownerId) throw new HttpError(409, 'Владельца удалить нельзя');
        db.prepare('DELETE FROM business_admins WHERE business_id = ? AND user_id = ?').run(id, userId);
        return { ok: true };
      },
    ],
  ],
});
