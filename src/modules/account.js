import * as auth from '../auth.js';
import { HttpError } from '../errors.js';

const publicUser = (u) => (u ? { firstName: u.first_name, lastName: u.last_name, phone: u.phone } : null);

/** Модуль «Аккаунт»: вход по телефону, регистрация администратора, профиль. @type {import('../app.js').Module} */
export const account = ({ db, google, businesses }) => {
  const isAdmin = (user) => Boolean(user) && businesses.managedBy(user.id).length > 0;
  return {
    routes: [
      [
        'GET',
        /^\/api\/me$/,
        ({ user, googleUser }) => ({
          user: publicUser(user),
          isAdmin: isAdmin(user),
          google: {
            required: google.required,
            email: googleUser?.email ?? null,
            picture: googleUser?.picture ?? null,
            phone: google.lastPhone(googleUser),
          },
        }),
      ],
      ['POST', /^\/api\/auth\/code$/, ({ body }) => ({ phone: auth.normalizePhone(body.phone) })],
      [
        'POST',
        /^\/api\/auth\/login$/,
        ({ body, login, googleUser }) => {
          const phone = auth.normalizePhone(body.phone);
          auth.verifyCode(phone, body.code);
          const user = db.transaction(() => google.bind(auth.findUser(db, phone), googleUser));
          if (!user) throw new HttpError(404, 'Этот номер ещё не зарегистрирован');
          login(user);
          return { isAdmin: isAdmin(user) };
        },
      ],
      [
        'POST',
        /^\/api\/auth\/register$/,
        ({ body, login, googleUser, now }) => {
          const phone = auth.normalizePhone(body.phone);
          auth.verifyCode(phone, body.code);
          const name = auth.requireName(body.businessName, 'название бизнеса');
          login(
            db.transaction(() => {
              const user = google.bind(auth.verifiedUser(db, { ...body, phone }, now), googleUser);
              businesses.ensureFirst(user, name, body.timezone); // повторная регистрация просто выполняет вход
              return user;
            }),
          );
          return { ok: true };
        },
      ],
      [
        'POST',
        /^\/api\/auth\/logout$/,
        ({ logout }) => {
          logout();
          return { ok: true };
        },
      ],
    ],
  };
};
