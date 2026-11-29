/**
 * _pushTexts — fixed wording of the per-player pushes, in every app language
 * (2026-11-29, owner: "native languages, English as the default").
 *
 * One makeT table per notification type; every key has every LANG. Only the
 * fixed wording is here — names, message text, group names, post / wallpaper
 * titles and pet names are user content and are never translated. The 'en'
 * rows are byte-for-byte the strings the senders sent before, so a player
 * with no saved language (older builds) gets exactly what they got before.
 * functions/test/pushTexts.test.js checks all of that.
 *
 * Also here: the small builders the senders share (chat preview, trade body,
 * wallpaper review, post comment / reaction text) and savedLangOf() for the
 * senders that already had a language source of their own.
 *
 * Senders must require this as require('./_pushTexts') so
 * functions-deploy/deploy.sh stages it.
 */
const admin = require('firebase-admin');
const { LANGS, makeT } = require('./_pushLang');

// ── Chat (notifyNewMessage, notifyGroupMessage) ─────────────────────────
const CHAT = {
  photo: {
    en: '📷 Photo', ar: '📷 صورة', de: '📷 Foto', es: '📷 Foto', fr: '📷 Photo', ko: '📷 사진', ru: '📷 Фото',
  },
  petOne: {
    en: '🐾 Sent a pet', ar: '🐾 أرسل حيوانًا', de: '🐾 Hat ein Pet geschickt', es: '🐾 Envió una mascota',
    fr: '🐾 A envoyé un animal', ko: '🐾 펫을 보냈어요', ru: '🐾 Прислан пет',
  },
  petMany: {
    en: '🐾 Sent {count} pets', ar: '🐾 أرسل حيوانات: {count}', de: '🐾 Hat {count} Pets geschickt',
    es: '🐾 Envió {count} mascotas', fr: '🐾 A envoyé {count} animaux', ko: '🐾 펫 {count}마리를 보냈어요',
    ru: '🐾 Прислано петов: {count}',
  },
  newMessage: {
    en: 'New message', ar: 'رسالة جديدة', de: 'Neue Nachricht', es: 'Nuevo mensaje', fr: 'Nouveau message',
    ko: '새 메시지', ru: 'Новое сообщение',
  },
  // Private-chat title when the sender's name is unknown.
  newMessageTitle: {
    en: 'New Message', ar: 'رسالة جديدة', de: 'Neue Nachricht', es: 'Nuevo mensaje', fr: 'Nouveau message',
    ko: '새 메시지', ru: 'Новое сообщение',
  },
  someone: {
    en: 'Someone', ar: 'شخص ما', de: 'Jemand', es: 'Alguien', fr: "Quelqu'un", ko: '누군가', ru: 'Кто-то',
  },
  groupChat: {
    en: 'Group Chat', ar: 'دردشة جماعية', de: 'Gruppenchat', es: 'Chat grupal', fr: 'Discussion de groupe',
    ko: '그룹 채팅', ru: 'Групповой чат',
  },
};

// ── Group invitation / join request ─────────────────────────────────────
const GROUP = {
  inviteTitle: {
    en: 'Group Invitation', ar: 'دعوة إلى مجموعة', de: 'Gruppeneinladung', es: 'Invitación a un grupo',
    fr: 'Invitation de groupe', ko: '그룹 초대', ru: 'Приглашение в группу',
  },
  inviteBody: {
    en: '{name} invited you to join "{group}"',
    ar: '{name} دعاك للانضمام إلى "{group}"',
    de: '{name} hat dich in „{group}“ eingeladen',
    es: '{name} te invitó a unirte a "{group}"',
    fr: '{name} t\'invite à rejoindre « {group} »',
    ko: '{name}님이 "{group}" 그룹에 초대했어요',
    ru: '{name} приглашает тебя в «{group}»',
  },
  joinTitle: {
    en: 'Join Request', ar: 'طلب انضمام', de: 'Beitrittsanfrage', es: 'Solicitud para unirse',
    fr: 'Demande pour rejoindre', ko: '가입 요청', ru: 'Заявка на вступление',
  },
  joinBody: {
    en: '{name} wants to join "{group}"',
    ar: '{name} يريد الانضمام إلى "{group}"',
    de: '{name} möchte „{group}“ beitreten',
    es: '{name} quiere unirse a "{group}"',
    fr: '{name} veut rejoindre « {group} »',
    ko: '{name}님이 "{group}" 그룹에 들어오고 싶어 해요',
    ru: '{name} хочет вступить в «{group}»',
  },
  group: {
    en: 'Group', ar: 'مجموعة', de: 'Gruppe', es: 'Grupo', fr: 'Groupe', ko: '그룹', ru: 'Группа',
  },
  someone: {
    en: 'Someone', ar: 'شخص ما', de: 'Jemand', es: 'Alguien', fr: "Quelqu'un", ko: '플레이어', ru: 'Кто-то',
  },
};

// ── Trade item alerts (notifyFromTrade) ─────────────────────────────────
const TRADE_ALERT = {
  buyTitle: {
    en: 'Items Available to Buy!', ar: 'عناصر متاحة للشراء!', de: 'Items zum Kaufen da!',
    es: '¡Ítems disponibles para comprar!', fr: 'Des objets à acheter !', ko: '살 수 있는 아이템이 나왔어요!',
    ru: 'Есть предметы на покупку!',
  },
  saleTitle: {
    en: 'Someone Needs Your Items!', ar: 'شخص ما يحتاج عناصرك!', de: 'Jemand braucht deine Items!',
    es: '¡Alguien necesita tus ítems!', fr: 'Quelqu\'un cherche tes objets !', ko: '누군가 내 아이템을 찾고 있어요!',
    ru: 'Кому-то нужны твои предметы!',
  },
  buyBody: {
    en: '🔥 Wow! {names} matched and available for buy now! Check trades.',
    ar: '🔥 رائع! يمكنك شراء {names} الآن! تفقّد التبادلات.',
    de: '🔥 Wow! {names} gibt es jetzt zu kaufen! Schau in die Trades.',
    es: '🔥 ¡Wow! Ya puedes comprar {names}. ¡Mira los tradeos!',
    fr: '🔥 Waouh ! Tu peux acheter {names} dès maintenant ! Va voir les échanges.',
    ko: '🔥 와! {names} 지금 살 수 있어요! 거래를 확인해 보세요.',
    ru: '🔥 Вау! {names} — уже можно купить! Загляни в трейды.',
  },
  saleBody: {
    en: '🔥 Wow! {names} matched and available for sell now! Check trades.',
    ar: '🔥 رائع! هناك من يبحث عن {names}، يمكنك البيع الآن! تفقّد التبادلات.',
    de: '🔥 Wow! Jemand sucht {names} – du kannst jetzt verkaufen! Schau in die Trades.',
    es: '🔥 ¡Wow! Alguien busca {names}, ¡ya puedes vender! Mira los tradeos.',
    fr: '🔥 Waouh ! Quelqu\'un cherche {names}, tu peux vendre ! Va voir les échanges.',
    ko: '🔥 와! {names} 찾는 사람이 있어요. 지금 팔 수 있어요! 거래를 확인해 보세요.',
    ru: '🔥 Вау! Кто-то ищет {names} — можно продать! Загляни в трейды.',
  },
};

// ── Trade accepted / ping / closed (notifyTradeAccept) ──────────────────
// pingBody / pingItems are the app's own notifications.trade_ping(_with_items).
const TRADE = {
  acceptedTitle: {
    en: '🤝 Trade Accepted!', ar: '🤝 تم قبول التبادل!', de: '🤝 Trade angenommen!', es: '🤝 ¡Tradeo aceptado!',
    fr: '🤝 Échange accepté !', ko: '🤝 거래 수락!', ru: '🤝 Трейд принят!',
  },
  pingTitle: {
    en: '📢 Trade Ping!', ar: '📢 طلب تبادل!', de: '📢 Trade-Anfrage!', es: '📢 ¡Te buscan para tradear!',
    fr: '📢 Demande d\'échange !', ko: '📢 거래 요청!', ru: '📢 Зовут на трейд!',
  },
  closedTitle: {
    en: '📴 Trade No Longer Available', ar: '📴 التبادل لم يعد متاحًا', de: '📴 Trade nicht mehr verfügbar',
    es: '📴 El tradeo ya no está disponible', fr: '📴 Échange plus disponible', ko: '📴 거래가 종료됐어요',
    ru: '📴 Трейд больше недоступен',
  },
  acceptedBody: {
    en: '{name} accepted your trade!', ar: '{name} قبل تبادلك!', de: '{name} hat deinen Trade angenommen!',
    es: '¡{name} aceptó tu tradeo!', fr: '{name} a accepté ton échange !', ko: '{name}님이 거래를 수락했어요!',
    ru: '{name} соглашается на твой трейд!',
  },
  pingBody: {
    en: '{name} wants to trade with you!', ar: '{name} يريد التبادل معك!', de: '{name} will mit dir traden!',
    es: '¡{name} quiere tradear contigo!', fr: '{name} veut échanger avec toi !', ko: '{name} 님이 거래하고 싶대요!',
    ru: '{name} предлагает тебе трейд!',
  },
  pingItems: {
    en: '{name} wants to trade with you! {items}', ar: '{name} يريد التبادل معك! {items}',
    de: '{name} will mit dir traden! {items}', es: '¡{name} quiere tradear contigo! {items}',
    fr: '{name} veut échanger avec toi ! {items}', ko: '{name} 님이 거래하고 싶대요! {items}',
    ru: '{name} предлагает тебе трейд! {items}',
  },
  closedBody: {
    en: 'A trade you accepted is no longer available.', ar: 'تبادل قبلته لم يعد متاحًا.',
    de: 'Ein Trade, den du angenommen hast, ist nicht mehr verfügbar.',
    es: 'Un tradeo que aceptaste ya no está disponible.', fr: 'Un échange que tu as accepté n\'est plus disponible.',
    ko: '수락한 거래를 더 이상 할 수 없어요.', ru: 'Принятый тобой трейд больше недоступен.',
  },
  someone: {
    en: 'Someone', ar: 'شخص ما', de: 'Jemand', es: 'Alguien', fr: "Quelqu'un", ko: '플레이어', ru: 'Кто-то',
  },
};

// ── Community wallpaper review (onCommunityWallpaperReviewed) ───────────
const WALLPAPER = {
  yourWallpaper: {
    en: 'Your wallpaper', ar: 'خلفيتك', de: 'Dein Hintergrundbild', es: 'Tu fondo', fr: 'Ton fond d\'écran',
    ko: '내 배경화면', ru: 'Твои обои',
  },
  approvedTitle: {
    en: 'Your wallpaper is live! 🎉', ar: 'خلفيتك منشورة الآن! 🎉', de: 'Dein Hintergrundbild ist online! 🎉',
    es: '¡Tu fondo ya está publicado! 🎉', fr: 'Ton fond d\'écran est en ligne ! 🎉', ko: '내 배경화면이 올라갔어요! 🎉',
    ru: 'Твои обои опубликованы! 🎉',
  },
  approvedBody: {
    en: '"{title}" is now in Community wallpapers. You got {stars} stars ⭐',
    ar: '"{title}" أصبحت الآن في خلفيات المجتمع. حصلت على {stars} نجوم ⭐',
    de: '„{title}“ ist jetzt bei den Community-Hintergrundbildern. Du hast {stars} Sterne bekommen ⭐',
    es: '"{title}" ya está en los fondos de la Comunidad. Ganaste {stars} estrellas ⭐',
    fr: '« {title} » est maintenant dans les fonds d\'écran de la Communauté. Tu as gagné {stars} étoiles ⭐',
    ko: '커뮤니티 배경화면에 올라갔어요: "{title}". 별 {stars}개를 받았어요 ⭐',
    ru: '«{title}» теперь в обоях Сообщества. Тебе начислено {stars} звёзд ⭐',
  },
  rejectedTitle: {
    en: 'Wallpaper not approved', ar: 'لم تتم الموافقة على الخلفية', de: 'Hintergrundbild nicht freigegeben',
    es: 'Fondo no aprobado', fr: 'Fond d\'écran refusé', ko: '배경화면이 승인되지 않았어요', ru: 'Обои не одобрены',
  },
  // {reason} is one of the reason_* rows below, written to fit here.
  rejectedBody: {
    en: '"{title}" was not approved because {reason}. You can send another one tomorrow.',
    ar: 'لم تتم الموافقة على "{title}" {reason}. يمكنك إرسال خلفية أخرى غدًا.',
    de: '„{title}“ wurde nicht freigegeben, weil {reason}. Du kannst morgen ein neues senden.',
    es: '"{title}" no fue aprobado porque {reason}. Puedes enviar otro mañana.',
    fr: '« {title} » n\'a pas été accepté, car {reason}. Tu pourras en envoyer un autre demain.',
    ko: '"{title}": {reason} 승인되지 않았어요. 내일 다른 배경화면을 보낼 수 있어요.',
    ru: 'Не удалось одобрить «{title}»: {reason}. Завтра можно отправить новые.',
  },
  reason_not_adopt_me: {
    en: 'it is not about Adopt Me', ar: 'لأنها لا تتعلق بـ Adopt Me', de: 'es nicht um Adopt Me geht',
    es: 'no es sobre Adopt Me', fr: 'il ne concerne pas Adopt Me', ko: 'Adopt Me와 관련이 없어서',
    ru: 'это не про Adopt Me',
  },
  reason_low_quality: {
    en: 'the picture quality is too low', ar: 'لأن جودة الصورة منخفضة جدًا', de: 'die Bildqualität zu niedrig ist',
    es: 'la calidad de la imagen es muy baja', fr: 'la qualité de l\'image est trop basse', ko: '사진 화질이 너무 낮아서',
    ru: 'слишком низкое качество картинки',
  },
  reason_not_yours: {
    en: 'it looks like someone else\'s picture', ar: 'لأنها تبدو صورة شخص آخر',
    de: 'es nach dem Bild von jemand anderem aussieht', es: 'parece ser la imagen de otra persona',
    fr: 'il semble être l\'image de quelqu\'un d\'autre', ko: '다른 사람의 사진으로 보여서',
    ru: 'похоже, это чужая картинка',
  },
  reason_inappropriate: {
    en: 'it is not allowed in the app', ar: 'لأنها غير مسموح بها في التطبيق', de: 'es in der App nicht erlaubt ist',
    es: 'no está permitido en la app', fr: 'il n\'est pas autorisé dans l\'appli', ko: '앱에서 허용되지 않는 내용이라서',
    ru: 'такое в приложении запрещено',
  },
  reason_other: {
    en: 'it does not fit the rules', ar: 'لأنها لا تتوافق مع القواعد', de: 'es nicht zu den Regeln passt',
    es: 'no cumple las reglas', fr: 'il ne respecte pas les règles', ko: '규칙에 맞지 않아서',
    ru: 'не подходит под правила',
  },
};
const WALLPAPER_REASONS = ['not_adopt_me', 'low_quality', 'not_yours', 'inappropriate'];

// ── Post comments (notifyPostComment) ───────────────────────────────────
const COMMENT = {
  creatorTitle: {
    en: 'New Comment on Your Post', ar: 'تعليق جديد على منشورك', de: 'Neuer Kommentar zu deinem Post',
    es: 'Nuevo comentario en tu publicación', fr: 'Nouveau commentaire sur ton post', ko: '내 게시물에 새 댓글',
    ru: 'Новый комментарий к твоему посту',
  },
  creatorBody: {
    en: '{name} commented on your post: "{desc}"', ar: '{name} علّق على منشورك: "{desc}"',
    de: '{name} hat deinen Post kommentiert: „{desc}“', es: '{name} comentó tu publicación: "{desc}"',
    fr: '{name} a commenté ton post : « {desc} »', ko: '{name}님이 내 게시물에 댓글을 남겼어요: "{desc}"',
    ru: '{name} комментирует твой пост: «{desc}»',
  },
  commenterTitle: {
    en: 'New Comment on Post', ar: 'تعليق جديد على منشور', de: 'Neuer Kommentar zu einem Post',
    es: 'Nuevo comentario en una publicación', fr: 'Nouveau commentaire sur un post', ko: '게시물에 새 댓글',
    ru: 'Новый комментарий к посту',
  },
  commenterBody: {
    en: '{name} also commented on "{desc}"', ar: '{name} علّق أيضًا على "{desc}"',
    de: '{name} hat auch „{desc}“ kommentiert', es: '{name} también comentó en "{desc}"',
    fr: '{name} a aussi commenté « {desc} »', ko: '{name}님도 "{desc}"에 댓글을 남겼어요',
    ru: '{name} тоже комментирует «{desc}»',
  },
  likerTitle: {
    en: 'New Comment on Post You Liked', ar: 'تعليق جديد على منشور أعجبك',
    de: 'Neuer Kommentar zu einem Post, der dir gefällt', es: 'Nuevo comentario en una publicación que te gustó',
    fr: 'Nouveau commentaire sur un post que tu aimes', ko: '좋아요한 게시물에 새 댓글',
    ru: 'Новый комментарий к посту, который тебе понравился',
  },
  likerBody: {
    en: '{name} commented on a post you liked: "{desc}"', ar: '{name} علّق على منشور أعجبك: "{desc}"',
    de: '{name} hat einen Post kommentiert, der dir gefällt: „{desc}“',
    es: '{name} comentó una publicación que te gustó: "{desc}"',
    fr: '{name} a commenté un post que tu aimes : « {desc} »', ko: '{name}님이 좋아요한 게시물에 댓글을 남겼어요: "{desc}"',
    ru: '{name} комментирует пост, который тебе понравился: «{desc}»',
  },
  aPost: {
    en: 'a post', ar: 'منشور', de: 'ein Post', es: 'una publicación', fr: 'un post', ko: '게시물', ru: 'пост',
  },
  someone: {
    en: 'Someone', ar: 'شخص ما', de: 'Jemand', es: 'Alguien', fr: "Quelqu'un", ko: '플레이어', ru: 'Кто-то',
  },
};

// ── Post reactions (notifyPostReaction) ─────────────────────────────────
const REACTION = {
  creatorTitle: {
    en: 'New Reaction on Your Post', ar: 'تفاعل جديد على منشورك', de: 'Neue Reaktion auf deinen Post',
    es: 'Nueva reacción en tu publicación', fr: 'Nouvelle réaction sur ton post', ko: '내 게시물에 새 반응',
    ru: 'Новая реакция на твой пост',
  },
  creatorBody: {
    en: '{name} reacted {emoji} to your post: "{desc}"', ar: '{name} تفاعل بـ {emoji} مع منشورك: "{desc}"',
    de: '{name} hat mit {emoji} auf deinen Post reagiert: „{desc}“',
    es: '{name} reaccionó con {emoji} a tu publicación: "{desc}"', fr: '{name} a réagi {emoji} à ton post : « {desc} »',
    ko: '{name}님이 내 게시물에 {emoji} 반응을 남겼어요: "{desc}"', ru: '{name} ставит {emoji} твоему посту: «{desc}»',
  },
  commenterTitle: {
    en: 'New Reaction on Post', ar: 'تفاعل جديد على منشور', de: 'Neue Reaktion auf einen Post',
    es: 'Nueva reacción en una publicación', fr: 'Nouvelle réaction sur un post', ko: '게시물에 새 반응',
    ru: 'Новая реакция на пост',
  },
  commenterBody: {
    en: '{name} reacted {emoji} on a post you commented on: "{desc}"',
    ar: '{name} تفاعل بـ {emoji} مع منشور علّقت عليه: "{desc}"',
    de: '{name} hat mit {emoji} auf einen Post reagiert, den du kommentiert hast: „{desc}“',
    es: '{name} reaccionó con {emoji} a una publicación que comentaste: "{desc}"',
    fr: '{name} a réagi {emoji} à un post que tu as commenté : « {desc} »',
    ko: '{name}님이 내가 댓글 단 게시물에 {emoji} 반응을 남겼어요: "{desc}"',
    ru: '{name} ставит {emoji} посту с твоим комментарием: «{desc}»',
  },
  likerTitle: {
    en: 'New Reaction on Post You Liked', ar: 'تفاعل جديد على منشور أعجبك',
    de: 'Neue Reaktion auf einen Post, der dir gefällt', es: 'Nueva reacción en una publicación que te gustó',
    fr: 'Nouvelle réaction sur un post que tu aimes', ko: '좋아요한 게시물에 새 반응',
    ru: 'Новая реакция на пост, который тебе понравился',
  },
  likerBody: {
    en: '{name} reacted {emoji} on a post you liked: "{desc}"', ar: '{name} تفاعل بـ {emoji} مع منشور أعجبك: "{desc}"',
    de: '{name} hat mit {emoji} auf einen Post reagiert, der dir gefällt: „{desc}“',
    es: '{name} reaccionó con {emoji} a una publicación que te gustó: "{desc}"',
    fr: '{name} a réagi {emoji} à un post que tu aimes : « {desc} »',
    ko: '{name}님이 좋아요한 게시물에 {emoji} 반응을 남겼어요: "{desc}"',
    ru: '{name} ставит {emoji} посту, который тебе понравился: «{desc}»',
  },
  aPost: COMMENT.aPost,
  someone: COMMENT.someone,
};

const TEXTS = { CHAT, GROUP, TRADE_ALERT, TRADE, WALLPAPER, COMMENT, REACTION };

const chatT = makeT(CHAT);
const groupT = makeT(GROUP);
const tradeAlertT = makeT(TRADE_ALERT);
const tradeT = makeT(TRADE);
const wallpaperT = makeT(WALLPAPER);
const commentT = makeT(COMMENT);
const reactionT = makeT(REACTION);

// ── Builders ────────────────────────────────────────────────────────────

/** Chat-message preview: the text itself, else a fixed line in `lang`. */
function chatPreview(r, lang) {
  if (r.text && String(r.text).trim()) return r.text;
  if (r.image_url || (Array.isArray(r.image_urls) && r.image_urls.length > 0)) return chatT(lang, 'photo');
  if (Array.isArray(r.fruits) && r.fruits.length > 0) {
    return r.fruits.length === 1 ? chatT(lang, 'petOne') : chatT(lang, 'petMany', { count: r.fruits.length });
  }
  return chatT(lang, 'newMessage');
}

/** notifyTradeAccept title. */
function tradeTitle(lang, type) {
  return type === 'trade_accepted' ? tradeT(lang, 'acceptedTitle')
    : type === 'trade_ping' ? tradeT(lang, 'pingTitle')
      : tradeT(lang, 'closedTitle');
}

/**
 * notifyTradeAccept body. The app writes `message` in English
 * (Code/Trades/tradeHelpers.js pingTrader: "<name> wants to trade with you!
 * (<items>)"). English keeps it as is. Other languages rebuild it only when it
 * is exactly that shape for this fromName; the item summary after it is kept
 * as written. Any other message is sent unchanged.
 */
function tradeBody(lang, { type, message, fromName }) {
  if (message) {
    if (lang === 'en' || type !== 'trade_ping' || !fromName) return message;
    const head = `${fromName} wants to trade with you!`;
    const msg = String(message);
    if (msg === head || msg === `${head} `) return tradeT(lang, 'pingBody', { name: fromName });
    if (msg.startsWith(`${head} `)) return tradeT(lang, 'pingItems', { name: fromName, items: msg.slice(head.length + 1) });
    return message;
  }
  const name = fromName || tradeT(lang, 'someone');
  return type === 'trade_accepted' ? tradeT(lang, 'acceptedBody', { name })
    : type === 'trade_ping' ? tradeT(lang, 'pingBody', { name })
      : tradeT(lang, 'closedBody');
}

/** Wallpaper review push → { title, body }, or null for another status. */
function wallpaperMessage(lang, after, stars) {
  const title = after.title || wallpaperT(lang, 'yourWallpaper');
  if (after.status === 'approved') {
    return { title: wallpaperT(lang, 'approvedTitle'), body: wallpaperT(lang, 'approvedBody', { title, stars }) };
  }
  if (after.status === 'rejected') {
    const reason = wallpaperT(lang, WALLPAPER_REASONS.includes(after.reason) ? `reason_${after.reason}` : 'reason_other');
    return { title: wallpaperT(lang, 'rejectedTitle'), body: wallpaperT(lang, 'rejectedBody', { title, reason }) };
  }
  return null;
}

/** Post text shown in comment / reaction pushes (first 50 characters). */
function postSnippet(postData, lang) {
  const d = postData.desc || postData.description;
  if (!d) return commentT(lang, 'aPost');
  return d.length > 50 ? d.substring(0, 50) + '...' : d;
}

/** role: 'creator' | 'commenter' | 'liker' → { title, body }. */
function commentMessage(lang, role, { name, desc }) {
  return { title: commentT(lang, `${role}Title`), body: commentT(lang, `${role}Body`, { name, desc }) };
}

function reactionMessage(lang, role, { name, emoji, desc }) {
  return { title: reactionT(lang, `${role}Title`), body: reactionT(lang, `${role}Body`, { name, emoji, desc }) };
}

/**
 * users/{uid}/lang when the app saved one we support, else null — for senders
 * that already have their own language source to fall back to. Never throws.
 */
async function savedLangOf(uid, db) {
  if (!uid) return null;
  try {
    const v = (await (db || admin.database()).ref(`users/${uid}/lang`).once('value')).val();
    if (v == null || v === '') return null;
    const s = String(v);
    const base = s.split('-')[0];
    return LANGS.includes(s) ? s : LANGS.includes(base) ? base : null;
  } catch (_) {
    return null;
  }
}

module.exports = {
  TEXTS, WALLPAPER_REASONS,
  chatT, groupT, tradeAlertT, tradeT, wallpaperT, commentT, reactionT,
  chatPreview, tradeTitle, tradeBody, wallpaperMessage, postSnippet, commentMessage, reactionMessage,
  savedLangOf,
};
