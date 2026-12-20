'use strict';

/* Russian interface for the web app.
 *
 * The app was written in English, and every screen builds its labels in place. Rather than
 * threading a `t()` call through sixteen thousand lines (and risking a missed one), this file
 * translates the rendered DOM: exact UI phrases come from the dictionary below, and a short
 * list of rules handles phrases with a number or a name inside. A MutationObserver keeps up
 * with modals, toasts and socket-driven updates.
 *
 * User content is never touched. Bubbles, names, previews, captions and poll text are skipped,
 * so a message that happens to say "Delete" stays a message. Switching language reloads the
 * page: English remains the source of truth on disk, so there is no reverse mapping to lose.
 *
 * Loaded before app.js. With any language other than Russian it does nothing at all, which
 * keeps the English test suite and every existing install byte-for-byte unchanged. */
(function () {
  var STORAGE_KEY = 'nest_language';
  var DICT = {
    /* ---------------- shell and static markup ---------------- */
    'Accept': 'Принять',
    'Add Nest to Home Screen': 'Добавить Nest на главный экран',
    'Add sticker': 'Добавить стикер',
    'All': 'Все',
    'Answer': 'Ответить',
    'Attach': 'Прикрепить',
    'Audio call': 'Аудиозвонок',
    'Back': 'Назад',
    'Bold (Ctrl+B)': 'Жирный (Ctrl+B)',
    'Camera': 'Камера',
    'Chat menu': 'Меню чата',
    'Close': 'Закрыть',
    'Cloud password': 'Облачный пароль',
    'Copy': 'Копировать',
    'Create account': 'Создать аккаунт',
    'Decline': 'Отклонить',
    'Delete': 'Удалить',
    'Drop files to send': 'Перетащите файлы, чтобы отправить',
    'Edit': 'Изменить',
    'Emoji': 'Эмодзи',
    'Emoji, stickers and GIFs': 'Эмодзи, стикеры и GIF',
    'Emoji, stickers, GIFs': 'Эмодзи, стикеры, GIF',
    'Enable message notifications': 'Включить уведомления о сообщениях',
    'End call': 'Завершить звонок',
    'File': 'Файл',
    'Flip camera': 'Переключить камеру',
    'Formatting': 'Форматирование',
    'Forward': 'Переслать',
    'Groups': 'Группы',
    'Hold': 'Удерживайте',
    'Hold to record voice; tap to switch to video': 'Удерживайте для записи голоса; нажмите, чтобы переключиться на видео',
    'Invite code': 'Код приглашения',
    'Italic (Ctrl+I)': 'Курсив (Ctrl+I)',
    'Link': 'Ссылка',
    'Locked': 'Заблокировано',
    'Message': 'Сообщение',
    'Monospace': 'Моноширинный',
    'New chat': 'Новый чат',
    'New version — reload': 'Новая версия — перезагрузить',
    'Next story': 'Следующая история',
    'Optional': 'Необязательно',
    'Password': 'Пароль',
    'Personal': 'Личное',
    'Photo or video': 'Фото или видео',
    'Pin / unpin': 'Закрепить / открепить',
    'Play / pause': 'Воспроизвести / пауза',
    'Poll': 'Опрос',
    'Previous story': 'Предыдущая история',
    'Private chats, groups, media and calls for your circle.': 'Личные чаты, группы, медиа и звонки для вашего круга.',
    'Profile': 'Профиль',
    'Quote': 'Цитата',
    'Reconnecting…': 'Переподключение…',
    'Remember me on this device': 'Запомнить меня на этом устройстве',
    'Reply': 'Ответить',
    'Schedule message': 'Запланировать сообщение',
    'Search chats': 'Поиск чатов',
    'Search emoji': 'Поиск эмодзи',
    'Search GIFs': 'Поиск GIF',
    'Search messages': 'Поиск сообщений',
    'Select a chat or start a new one': 'Выберите чат или начните новый',
    'Self-destruct timer': 'Таймер самоуничтожения',
    'Send': 'Отправить',
    'Send (hold to pick an effect)': 'Отправить (удерживайте, чтобы выбрать эффект)',
    'Send silently': 'Отправить без звука',
    'Server connection': 'Подключение к серверу',
    'Sign in': 'Войти',
    'Spoiler': 'Спойлер',
    'Stickers': 'Стикеры',
    'Stories': 'Истории',
    'Strikethrough': 'Зачёркнутый',
    'Tags': 'Метки',
    'Two-step verification': 'Двухэтапная проверка',
    'Underline': 'Подчёркнутый',
    'Username': 'Имя пользователя',
    'Video call': 'Видеозвонок',
    'Video message': 'Видеосообщение',

    /* ---------------- dates, units, sizes ---------------- */
    '0 B': '0 Б',
    '1 day': '1 день',
    '1 h': '1 ч',
    '1 hour': '1 час',
    '1 min': '1 мин',
    '1 s': '1 с',
    '1 week': '1 неделя',
    '10 s': '10 с',
    '15 min': '15 мин',
    '2 days': '2 дня',
    '30 s': '30 с',
    '4–8 digits': '4–8 цифр',
    '5 min': '5 мин',
    '5 s': '5 с',
    '8 hours': '8 часов',
    'day and month only': 'только день и месяц',
    'Forever': 'Навсегда',
    'Invalid Date': 'Неверная дата',
    'Today': 'Сегодня',
    'Tomorrow 9:00': 'Завтра 9:00',
    'Yesterday': 'Вчера',
    'off': 'выкл.',
    'offline': 'не в сети',
    'last seen just now': 'был(а) только что',
    'in 1 day': 'через 1 день',
    'in 1 hour': 'через 1 час',
    'In 1 hour': 'Через 1 час',
    'in 1 week': 'через 1 неделю',
    'in 15 minutes': 'через 15 минут',
    'In 30 minutes': 'Через 30 минут',
    'in 5 minutes': 'через 5 минут',
    'In 5 minutes': 'Через 5 минут',

    /* ---------------- auth, profile, settings ---------------- */
    'A birthday shows on your profile. Leave it empty to hide it.': 'День рождения виден в профиле. Оставьте поле пустым, чтобы скрыть его.',
    'About me': 'О себе',
    'Accent colour': 'Акцентный цвет',
    'Add': 'Добавить',
    'Add folder': 'Добавить папку',
    'Add more': 'Добавить ещё',
    'Add photo': 'Добавить фото',
    'Admin': 'Админ',
    'Admin titles': 'Админские звания',
    'All chats': 'Все чаты',
    'Amber': 'Янтарный',
    'Appearance': 'Оформление',
    'Archive': 'Архив',
    'Archive chat': 'Архивировать чат',
    'Archived': 'В архиве',
    'Aurora': 'Аврора',
    'Berry': 'Ягодный',
    'Birthday': 'День рождения',
    'Birthday saved': 'День рождения сохранён',
    'Blue': 'Синий',
    'Bubble corners': 'Углы пузырей',
    'Change / remove passcode': 'Изменить / удалить код-пароль',
    'Change password': 'Изменить пароль',
    'Change photo': 'Изменить фото',
    'Chat': 'Чат',
    'Chat wallpaper': 'Обои чата',
    'Clear cache': 'Очистить кеш',
    'Close friends': 'Близкие друзья',
    'Cloud password required': 'Требуется облачный пароль',
    'Contacts': 'Контакты',
    'Cover pattern': 'Узор обложки',
    'Current password': 'Текущий пароль',
    'Dark': 'Тёмная',
    'Default': 'По умолчанию',
    'Done': 'Готово',
    'Dusk': 'Сумерки',
    'Family': 'Семья',
    'Family badge': 'Значок семьи',
    'Fingerprint not recognised': 'Отпечаток не распознан',
    'Fingerprint setup cancelled': 'Настройка отпечатка отменена',
    'Fingerprint unlock off': 'Разблокировка отпечатком выкл.',
    'Fingerprint unlock on': 'Разблокировка отпечатком вкл.',
    'Fingerprint unlock: on (tap to remove)': 'Разблокировка отпечатком: вкл. (нажмите, чтобы убрать)',
    'Folders': 'Папки',
    'Forest': 'Лес',
    'Give the folder a name': 'Дайте папке название',
    'Graphite': 'Графит',
    'Home Wi-Fi (LAN) address — optional': 'Домашний Wi-Fi (LAN) адрес — необязательно',
    'Language': 'Язык',
    'Choose the interface language. Push notifications follow it too.': 'Выберите язык интерфейса. Уведомления тоже будут на нём.',
    'My profile': 'Мой профиль',
    'Nest on the Home Screen': 'Nest на главном экране',
    'On iPhone, notifications only reach an installed web app.': 'На iPhone уведомления приходят только в установленное веб-приложение.',
    'On iPhone, notifications only reach an installed web app. This is how Safari installs Nest:': 'На iPhone уведомления приходят только в установленное веб-приложение. Вот как установить Nest в Safari:',
    'On iPhone, notifications only reach an installed web app. Open this link in Safari first, then install it:': 'На iPhone уведомления приходят только в установленное веб-приложение. Сначала откройте эту ссылку в Safari, затем установите:',
    'This is how Safari installs Nest:': 'Вот как установить Nest в Safari:',
    'Open this link in Safari first, then install it:': 'Сначала откройте эту ссылку в Safari, затем установите:',
    'Open the address in Safari.': 'Откройте адрес в Safari.',
    'Tap the Share button in the toolbar.': 'Нажмите кнопку «Поделиться» на панели.',
    'Choose “Add to Home Screen”.': 'Выберите «На экран „Домой“».',
    'Tap “Add”, then open Nest from the new icon.': 'Нажмите «Добавить», затем откройте Nest с новой иконки.',
    'Open the installed app once and allow notifications when it asks. After that, messages arrive even when Nest is closed.': 'Откройте установленное приложение один раз и разрешите уведомления. После этого сообщения будут приходить, даже когда Nest закрыт.',
    'Got it': 'Понятно',
    'Last seen & online': 'Был(а) в сети и онлайн',
    'Light': 'Светлая',
    'Linen': 'Лён',
    'Log out': 'Выйти из аккаунта',
    'Message sound': 'Звук сообщения',
    'Message text size': 'Размер текста сообщений',
    'Mint': 'Мятный',
    'Mobile': 'Мобильный',
    'My story': 'Моя история',
    'New password (6+ characters)': 'Новый пароль (6+ символов)',
    'No separate outputs found. Use your phone\'s volume buttons.': 'Отдельные устройства вывода не найдены. Используйте кнопки громкости телефона.',
    'No sessions.': 'Нет сеансов.',
    'No status': 'Без статуса',
    'Notifications & tones': 'Уведомления и звуки',
    'Notifications on': 'Уведомления включены',
    'Off': 'Выкл.',
    'Only admins can change these settings.': 'Только админы могут менять эти настройки.',
    'Passcode lock is on.': 'Код-пароль включён.',
    'Passcode lock protects the app when it opens.': 'Код-пароль защищает приложение при запуске.',
    'Passcode removed': 'Код-пароль удалён',
    'Passcode updated': 'Код-пароль обновлён',
    'Password changed': 'Пароль изменён',
    'Phone number': 'Номер телефона',
    'Play a test tone': 'Воспроизвести тестовый сигнал',
    'Privacy': 'Приватность',
    'Profile colour': 'Цвет профиля',
    'Green': 'Зелёный',
    'Crimson': 'Багровый',
    'Teal': 'Бирюзовый',
    'Plum': 'Сливовый',
    'Slate': 'Сланцевый',
    'Waves': 'Волны',
    'Dots': 'Точки',
    'Grid': 'Сетка',
    'Rings': 'Кольца',
    'Diagonal': 'Диагональ',
    'Profile music': 'Музыка профиля',
    'profile music': 'музыка профиля',
    'Star': 'Звезда',
    'Crown': 'Корона',
    'Heart': 'Сердце',
    'Shield': 'Щит',
    'Spark': 'Искра',
    'Moon': 'Луна',
    'Video messages': 'Видеосообщения',
    'Your profile': 'Ваш профиль',
    'Profile music removed': 'Музыка профиля удалена',
    'Profile music updated': 'Музыка профиля обновлена',
    'Profile photo': 'Фото профиля',
    'Profile photos': 'Фото профиля',
    'Profile track': 'Трек профиля',
    'Remote / tunnel address': 'Удалённый / туннельный адрес',
    'Reset avatar': 'Сбросить аватар',
    'Ring for incoming calls': 'Звонить при входящих',
    'Rose': 'Розовый',
    'Sand': 'Песок',
    'Save': 'Сохранить',
    'Save & reconnect': 'Сохранить и подключиться',
    'Save birthday': 'Сохранить день рождения',
    'Save profile': 'Сохранить профиль',
    'Saved': 'Сохранено',
    'Saved — reconnecting…': 'Сохранено — переподключение…',
    'Saved — reloading…': 'Сохранено — перезагрузка…',
    'Saved connection forgotten. Reloading…': 'Сохранённое подключение забыто. Перезагрузка…',
    'Scan QR': 'Сканировать QR',
    'Security': 'Безопасность',
    'Sessions': 'Сеансы',
    'Set passcode': 'Задать код-пароль',
    'Set photo': 'Установить фото',
    'Set up fingerprint unlock': 'Настроить разблокировку отпечатком',
    'Show my QR': 'Показать мой QR',
    'Sign out': 'Выйти',
    'Sign out every other device?': 'Выйти на всех других устройствах?',
    'Silent send — no sound': 'Тихая отправка — без звука',
    'Silent send off': 'Тихая отправка выкл.',
    'Silent send on': 'Тихая отправка вкл.',
    'Status': 'Статус',
    'Status cleared': 'Статус очищен',
    'Status updated': 'Статус обновлён',
    'Storage': 'Хранилище',
    'System default': 'По умолчанию',
    'Theme': 'Тема',
    'Title': 'Название',
    'Title is required': 'Требуется название',
    'Title saved': 'Название сохранено',
    'Turn off 2FA': 'Отключить 2FA',
    'Turn on 2FA': 'Включить 2FA',
    'Two-step verification adds a cloud password after your main password.': 'Двухэтапная проверка добавляет облачный пароль после основного.',
    'Two-step verification is on. A cloud password is required after your main password.': 'Двухэтапная проверка включена. После основного пароля требуется облачный пароль.',
    'Two-step verification off': 'Двухэтапная проверка выкл.',
    'Two-step verification on': 'Двухэтапная проверка вкл.',
    'Unlock': 'Разблокировать',
    'Unlock with fingerprint': 'Разблокировать отпечатком',
    'Unlocked': 'Разблокировано',
    'Vibration': 'Вибрация',
    'Violet': 'Фиолетовый',
    'Who can see it': 'Кто может это видеть',
    'Wrong cloud password': 'Неверный облачный пароль',
    'Wrong passcode': 'Неверный код-пароль',
    'Your current account password': 'Текущий пароль аккаунта',

    /* ---------------- chats and messages ---------------- */
    'Add a caption…': 'Добавить подпись…',
    'Add to my story': 'Добавить в мою историю',
    'An admin must approve your request.': 'Админ должен одобрить ваш запрос.',
    'Approve': 'Одобрить',
    'Ask a question': 'Задать вопрос',
    'Attachment': 'Вложение',
    'Audio': 'Аудио',
    'Audio device': 'Аудиоустройство',
    'Audio output changed': 'Аудиовыход изменён',
    'Audio: headset': 'Аудио: гарнитура',
    'Audio: system default': 'Аудио: по умолчанию',
    'Bluetooth headset': 'Bluetooth-гарнитура',
    'Call': 'Звонок',
    'Call declined': 'Звонок отклонён',
    'Call disconnected': 'Связь прервана',
    'Call ended': 'Звонок завершён',
    'Call failed': 'Не удалось позвонить',
    'Calls work in direct and group chats': 'Звонки работают в личных и групповых чатах',
    'Camera and microphone need HTTPS': 'Камере и микрофону нужен HTTPS',
    'Camera blocked — recording audio only': 'Камера заблокирована — записывается только звук',
    'Camera off': 'Камера выкл.',
    'Camera on': 'Камера вкл.',
    'Cancel': 'Отмена',
    'Channel': 'Канал',
    'Channel info': 'О канале',
    'Channel name': 'Название канала',
    'Channels': 'Каналы',
    'Choose a video for a video message': 'Выберите видео для видеосообщения',
    'Clear': 'Очистить',
    'clear for everyone': 'удалить у всех',
    'Clear for everyone': 'Удалить у всех',
    'clear for me': 'удалить у меня',
    'Clear for me': 'Удалить у меня',
    'Clear this history on this device? Other members keep their copy.': 'Очистить историю на этом устройстве? У других участников останутся копии.',
    'Collapse': 'Свернуть',
    'Comment': 'Комментарий',
    'Comments': 'Комментарии',
    'Comments go to the group': 'Комментарии отправляются в группу',
    'Confetti': 'Конфетти',
    'Confirm': 'Подтвердить',
    'Copied': 'Скопировано',
    'Copy failed': 'Не удалось скопировать',
    'Copy failed — select the text': 'Не удалось скопировать — выделите текст',
    'Correct': 'Верно',
    'Correct answer': 'Правильный ответ',
    'Create': 'Создать',
    'Create a pack first': 'Сначала создайте набор',
    'Create highlight': 'Создать подборку',
    'Create poll': 'Создать опрос',
    'Create your own pack to add stickers': 'Создайте свой набор, чтобы добавлять стикеры',
    'Delete chat': 'Удалить чат',
    'Delete for everyone': 'Удалить у всех',
    'Delete for me': 'Удалить у меня',
    'Delete this chat for everyone?': 'Удалить этот чат у всех?',
    'Delete this folder?': 'Удалить эту папку?',
    'Delete this history for everyone in the chat? This cannot be undone.': 'Удалить историю у всех в чате? Это нельзя отменить.',
    'Deleted': 'Удалено',
    'Demote': 'Снять права',
    'Direct chats': 'Личные чаты',
    'Discussion group': 'Группа обсуждения',
    'Discussion unlinked': 'Обсуждение отвязано',
    'Download': 'Скачать',
    'download failed': 'загрузка не удалась',
    'Drag to move, pinch or scroll to zoom.': 'Перетаскивайте, чтобы двигать; щипок или прокрутка — масштаб.',
    'Drag to reposition · scroll to zoom': 'Перетащите, чтобы сдвинуть · прокрутите для масштаба',
    'Draw': 'Рисовать',
    'Earpiece': 'Телефонная трубка',
    'Edit folder': 'Изменить папку',
    'Edit message': 'Изменить сообщение',
    'Edit photo': 'Изменить фото',
    'Editing message': 'Редактирование сообщения',
    'Emoji sticker': 'Эмодзи-стикер',
    'Enable notifications': 'Включить уведомления',
    'End': 'Завершить',
    'End all other sessions': 'Завершить все другие сеансы',
    'End for all': 'Завершить для всех',
    'Enter': 'Войти',
    'Enter 4–8 digits': 'Введите 4–8 цифр',
    'Enter a valid address first': 'Сначала введите корректный адрес',
    'Enter an address before showing a code': 'Введите адрес перед показом кода',
    'Enter at least one address': 'Введите хотя бы один адрес',
    'Escape': 'Экранирование',
    'Everybody': 'Все',
    'Everyone': 'Все',
    'Excluding muted': 'Кроме без звука',
    'Explanation (shown after answering, optional)': 'Пояснение (показывается после ответа, необязательно)',
    'Failed': 'Не удалось',
    'File too large for this server': 'Файл слишком большой для этого сервера',
    'Files': 'Файлы',
    'Files on mobile data': 'Файлы в мобильной сети',
    'Files on Wi-Fi': 'Файлы по Wi-Fi',
    'Find a message': 'Найти сообщение',
    'Fire': 'Огонь',
    'Fireworks': 'Фейерверк',
    'Flip': 'Перевернуть',
    'Folder added': 'Папка добавлена',
    'Folder saved': 'Папка сохранена',
    'for everyone': 'для всех',
    'Forget': 'Забыть',
    'Forwarded': 'Переслано',
    'Forwarded messages': 'Пересланные сообщения',
    'Forwarded without the author': 'Переслано без автора',
    'Group': 'Группа',
    'Group call': 'Групповой звонок',
    'Group info': 'О группе',
    'Group name': 'Название группы',
    'Group settings': 'Настройки группы',
    'Hearts': 'Сердца',
    'Highlight': 'Подборка',
    'Highlight created': 'Подборка создана',
    'Highlight name': 'Название подборки',
    'Highlights': 'Подборки',
    'History cleared': 'История очищена',
    'History cleared for everyone': 'История очищена у всех',
    'Hold for video': 'Удерживайте для видео',
    'Hold for voice': 'Удерживайте для голоса',
    'Locked · tap Send when ready': 'Закреплено · нажмите «Отправить», когда готово',
    'Image conversion failed': 'Не удалось преобразовать изображение',
    'Incoming call': 'Входящий звонок',
    'Incoming video call': 'Входящий видеозвонок',
    'Invite links': 'Ссылки-приглашения',
    'Join': 'Присоединиться',
    'Join discussion': 'Присоединиться к обсуждению',
    'Join the discussion group to read and write comments.': 'Присоединитесь к группе обсуждения, чтобы читать и писать комментарии.',
    'Joined the discussion': 'Присоединился к обсуждению',
    'Later': 'Позже',
    'Leave': 'Выйти',
    'Leave chat': 'Выйти из чата',
    'Leave this chat?': 'Выйти из этого чата?',
    'Let a family member scan this from Server connection.': 'Пусть член семьи отсканирует это в разделе «Подключение к серверу».',
    'Link address': 'Адрес ссылки',
    'Link copied': 'Ссылка скопирована',
    'Link needing approval': 'Ссылка требует одобрения',
    'Links': 'Ссылки',
    'Lost connection to a participant': 'Связь с участником потеряна',
    'Media': 'Медиа',
    'Member added': 'Участник добавлен',
    'Members': 'Участники',
    'Message actions': 'Действия с сообщением',
    'Message is not in the loaded history': 'Сообщение не в загруженной истории',
    'Microphone access was blocked': 'Доступ к микрофону заблокирован',
    'Microphone blocked': 'Микрофон заблокирован',
    'Microphone off': 'Микрофон выкл.',
    'Microphone on': 'Микрофон вкл.',
    'Minimise': 'Свернуть',
    'Missed call': 'Пропущенный звонок',
    'Moved to chats': 'Перемещено в чаты',
    'multiple choice': 'несколько вариантов',
    'Music': 'Музыка',
    'Mute': 'Без звука',
    'Mute notifications': 'Отключить уведомления',
    'Name [emoji]': 'Имя [эмодзи]',
    'Name the highlight': 'Назовите подборку',
    'Neither address answered. Check the server and the tunnel.': 'Ни один адрес не ответил. Проверьте сервер и туннель.',
    'Nest call': 'Звонок Nest',
    'New emoji pack': 'Новый набор эмодзи',
    'New folder': 'Новая папка',
    'New highlight from chosen stories': 'Новая подборка из выбранных историй',
    'New link': 'Новая ссылка',
    'New message': 'Новое сообщение',
    'New sticker pack': 'Новый набор стикеров',
    'New topic': 'Новая тема',
    'New version — update': 'Новая версия — обновить',
    'No': 'Нет',
    'No camera': 'Нет камеры',
    'No chats found': 'Чаты не найдены',
    'No chats yet — tap + to start': 'Пока нет чатов — нажмите +, чтобы начать',
    'No comments yet.': 'Пока нет комментариев.',
    'No connection — showing saved chats': 'Нет соединения — показаны сохранённые чаты',
    'No discussion group': 'Нет группы обсуждения',
    'No emoji found. Try a word like "food", "heart" or "travel".': 'Эмодзи не найдены. Попробуйте слово вроде «еда», «сердце» или «путешествие».',
    'No GIFs match that search.': 'По этому запросу нет GIF.',
    'No links shared yet': 'Пока нет ссылок',
    'No links yet.': 'Пока нет ссылок.',
    'No messages yet': 'Пока нет сообщений',
    'No music shared yet': 'Пока нет музыки',
    'No one with that username': 'Пользователь с таким именем не найден',
    'No other accounts yet. Invite someone by sharing the URL.': 'Пока нет других аккаунтов. Пригласите кого-нибудь, поделившись ссылкой.',
    'No packs yet. Create one and upload animated WebP or short videos.': 'Пока нет наборов. Создайте набор и загрузите анимированные WebP или короткие видео.',
    'No pinned messages': 'Нет закреплённых сообщений',
    'no poll': 'без опроса',
    'No profile stories': 'Нет историй в профиле',
    'No screen': 'Нет экрана',
    'No sticker packs yet. Create one below.': 'Пока нет наборов стикеров. Создайте набор ниже.',
    'No stories right now': 'Сейчас нет историй',
    'Nobody': 'Никто',
    'Nobody matches.': 'Никого не найдено.',
    'None': 'Нет',
    'not configured': 'не настроено',
    'Not connected': 'Не подключено',
    'Not quite': 'Не совсем',
    'not reachable': 'недоступно',
    'Not sent — tap to retry': 'Не отправлено — нажмите, чтобы повторить',
    'Not signed in': 'Вход не выполнен',
    'not transcribed': 'без расшифровки',
    'Nothing found': 'Ничего не найдено',
    'Nothing here yet.': 'Здесь пока ничего нет.',
    'Nothing in this folder': 'В этой папке ничего нет',
    'Nothing recognizable was heard.': 'Не удалось разобрать речь.',
    'Nothing scheduled.': 'Ничего не запланировано.',
    'Nothing shared yet': 'Пока ничего не опубликовано',
    'Nothing to remove here': 'Здесь нечего удалять',
    'Notifications are blocked in browser settings': 'Уведомления заблокированы в настройках браузера',
    'Notifications enabled — you will get them even when Nest is closed': 'Уведомления включены — они придут, даже когда Nest закрыт',
    'Notifications enabled for this tab only': 'Уведомления включены только для этой вкладки',
    'Notifications enabled, background push is unsupported here': 'Уведомления включены, фоновая отправка здесь не поддерживается',
    'Notifications enabled, but background push failed': 'Уведомления включены, но фоновая отправка не удалась',
    'Notifications muted': 'Уведомления отключены',
    'Notifications need HTTPS in this browser': 'Для уведомлений нужен HTTPS в этом браузере',
    'Notifications not enabled': 'Уведомления не включены',
    'Only muted': 'Только без звука',
    'Only unread': 'Только непрочитанные',
    'Open': 'Открыть',
    'Open a chat first': 'Сначала откройте чат',
    'Open a direct chat first': 'Сначала откройте личный чат',
    'Open a direct chat to call': 'Откройте личный чат, чтобы позвонить',
    'Open preview': 'Открыть предпросмотр',
    'Pack created': 'Набор создан',
    'Pack name': 'Название набора',
    'Paper': 'Бумага',
    'Party': 'Вечеринка',
    'Pause': 'Пауза',
    'People': 'Люди',
    'Photo': 'Фото',
    'Photo edited': 'Фото изменено',
    'Photo must be under 8 MB': 'Фото должно быть меньше 8 МБ',
    'Photo removed': 'Фото удалено',
    'Photo updated': 'Фото обновлено',
    'Photos': 'Фото',
    'Pick a correct answer': 'Выберите правильный ответ',
    'Pick a photo first': 'Сначала выберите фото',
    'Pick a photo or video first': 'Сначала выберите фото или видео',
    'Pick a time at least a minute ahead': 'Выберите время не раньше чем через минуту',
    'Pick an image first': 'Сначала выберите изображение',
    'Pick any emoji or sticker to react': 'Выберите эмодзи или стикер для реакции',
    'Pick at least one story': 'Выберите хотя бы одну историю',
    'Pick the emoji that best matches this sticker.': 'Выберите эмодзи, который лучше всего подходит этому стикеру.',
    'Picture-in-Picture is not available here': 'Картинка в картинке здесь недоступна',
    'Picture-in-Picture was blocked': 'Картинка в картинке заблокирована',
    'Pin a track': 'Закрепить трек',
    'Pinned': 'Закреплено',
    'Pinned track': 'Закреплённый трек',
    'Place': 'Место',
    'Place name': 'Название места',
    'Play': 'Воспроизвести',
    'Play video message': 'Воспроизвести видеосообщение',
    'Playback speed': 'Скорость воспроизведения',
    'Point the camera at the connection QR code': 'Наведите камеру на QR-код подключения',
    'Poll (optional)': 'Опрос (необязательно)',
    'Poll created': 'Опрос создан',
    'Portable builds update from the downloads page': 'Портативные сборки обновляются со страницы загрузок',
    'Preview failed': 'Не удалось показать предпросмотр',
    'Preview is not available for this type.': 'Предпросмотр для этого типа недоступен.',
    'Publish': 'Опубликовать',
    'pushing to GitHub': 'отправка в GitHub',
    'QR scanning needs a newer WebView — paste the link instead': 'Для сканирования QR нужен более новый WebView — вставьте ссылку',
    'QR unavailable — copy the link instead.': 'QR недоступен — скопируйте ссылку.',
    'Question': 'Вопрос',
    'Quiz created': 'Викторина создана',
    'React': 'Реакция',
    'Recent': 'Недавние',
    'Recording is not supported here': 'Запись здесь не поддерживается',
    'Recording is not supported in this browser': 'Запись не поддерживается в этом браузере',
    'Recording needs HTTPS': 'Для записи нужен HTTPS',
    'Recording too short': 'Запись слишком короткая',
    'Remove': 'Удалить',
    'Replace track': 'Заменить трек',
    'Request sent': 'Запрос отправлен',
    'Requires approval': 'Требует одобрения',
    'Reset': 'Сбросить',
    'Restrict a member': 'Ограничить участника',
    'Restrictions updated': 'Ограничения обновлены',
    'Revoke': 'Отозвать',
    'Runs recognition on this device. Nothing is uploaded.': 'Распознавание выполняется на этом устройстве. Ничего не загружается.',
    'Save sticker': 'Сохранить стикер',
    'Schedule': 'Запланировать',
    'Scheduled messages': 'Запланированные сообщения',
    'Screen shared': 'Экран показан',
    'Screen sharing needs a group call': 'Для показа экрана нужен групповой звонок',
    'Screen sharing stopped': 'Показ экрана остановлен',
    'Search all chats': 'Искать во всех чатах',
    'Search in chat': 'Искать в чате',
    'Search people': 'Искать людей',
    'Secret chat': 'Секретный чат',
    'Self-destruct off': 'Самоуничтожение выкл.',
    'Send attachment': 'Отправить вложение',
    'Send failed': 'Не удалось отправить',
    'Send without effect': 'Отправить без эффекта',
    'Send without sound': 'Отправить без звука',
    'Sending GIF…': 'Отправка GIF…',
    'Sent': 'Отправлено',
    'Session ended': 'Сеанс завершён',
    'Share': 'Поделиться',
    'Share screen': 'Показать экран',
    'Shared folder': 'Общая папка',
    'Shared media': 'Общие медиа',
    'Showing General': 'Показано «Общее»',
    'Sign in again to transcribe': 'Войдите снова, чтобы расшифровать',
    'Slide up to lock · slide left to cancel': 'Сдвиньте вверх, чтобы закрепить · сдвиньте влево, чтобы отменить',
    'Slow mode': 'Медленный режим',
    'Slow mode off': 'Медленный режим выкл.',
    'Slow mode on': 'Медленный режим вкл.',
    'Smileys & faces': 'Смайлы и лица',
    'Speaker': 'Динамик',
    'Sticker': 'Стикер',
    'Sticker added': 'Стикер добавлен',
    'Sticker emoji': 'Эмодзи стикера',
    'Sticker must be under 8 MB': 'Стикер должен быть меньше 8 МБ',
    'Still connecting…': 'Подключение…',
    'Stop share': 'Остановить показ',
    'Stop sharing': 'Остановить показ',
    'Story': 'История',
    'Story published': 'История опубликована',
    'Symbols': 'Символы',
    'Tag a message in Saved Messages to find it here.': 'Отметьте сообщение в «Избранном», чтобы найти его здесь.',
    'Tags saved': 'Метки сохранены',
    'Tap a colour in the picture to erase it': 'Нажмите на цвет на картинке, чтобы стереть его',
    'Tap a GIF to send it into the current chat.': 'Нажмите на GIF, чтобы отправить его в текущий чат.',
    'Tap play to start the track': 'Нажмите «Воспроизвести», чтобы начать трек',
    'Tap to download': 'Нажмите, чтобы скачать',
    'Ten options is the maximum': 'Максимум десять вариантов',
    'Test both': 'Проверить оба',
    'Text': 'Текст',
    'Text to add': 'Текст для добавления',
    'That call has already ended': 'Этот звонок уже завершён',
    'That code is not a connection code': 'Этот код не является кодом подключения',
    'That file could not be decoded': 'Не удалось декодировать файл',
    'That file is not an image': 'Этот файл не изображение',
    'That folder link is dead': 'Эта ссылка на папку не работает',
    'That highlight is empty': 'Эта подборка пуста',
    'That message is older than the loaded page': 'Это сообщение старше загруженной страницы',
    'The phone refused that route': 'Телефон отклонил этот маршрут',
    'The server has no matching package — opening the downloads page': 'На сервере нет подходящего пакета — открываем страницу загрузок',
    'The server is not answering. Check your connection and try again.': 'Сервер не отвечает. Проверьте соединение и попробуйте снова.',
    'The speech service is unreachable. It needs a connection, but your audio never leaves the device.': 'Служба распознавания недоступна. Нужно соединение, но ваш звук не покидает устройство.',
    'This browser can only transcribe while you record, not a finished note.': 'Этот браузер может расшифровывать только во время записи, а не готовую заметку.',
    'This browser cannot decode audio': 'Этот браузер не может декодировать аудио',
    'This browser cannot decode this recording': 'Этот браузер не может декодировать эту запись',
    'This browser cannot transcribe a finished recording': 'Этот браузер не может расшифровать готовую запись',
    'This browser cannot transcribe on-device': 'Этот браузер не может расшифровывать на устройстве',
    'This chat self-destructs': 'Этот чат самоуничтожается',
    'This device has no camera scanner — paste the link instead': 'На этом устройстве нет сканера камеры — вставьте ссылку',
    'This device has no fingerprint or face unlock': 'На этом устройстве нет отпечатка или разблокировки лицом',
    'This device refused the switch': 'Это устройство отклонило переключение',
    'This message could not be opened': 'Не удалось открыть это сообщение',
    'This pack is empty. Add a picture below.': 'Этот набор пуст. Добавьте картинку ниже.',
    'This person keeps their photos private.': 'Этот человек скрывает свои фото.',
    'Thumbs up': 'Большой палец вверх',
    'Topic name': 'Название темы',
    'Topics': 'Темы',
    'Topics off': 'Темы выкл.',
    'Topics on': 'Темы вкл.',
    'Total size must be between 1 byte and 2 GB': 'Общий размер должен быть от 1 байта до 2 ГБ',
    'Total size must be between 0 bytes and 2 GB': 'Общий размер должен быть от 0 байт до 2 ГБ',
    'Uploading photo…': 'Загрузка фото…',
    'Uploading video…': 'Загрузка видео…',
    'Track must be under 20 MB': 'Трек должен быть меньше 20 МБ',
    'Transcribe': 'Расшифровать',
    'Transcribe again': 'Расшифровать снова',
    'Transcribes with the browser\'s own speech service. Nothing is uploaded.': 'Расшифровка через встроенную службу браузера. Ничего не загружается.',
    'Travel & places': 'Путешествия и места',
    'Type a message or attach something first': 'Сначала введите сообщение или прикрепите что-нибудь',
    'Type a word, or pick a day.': 'Введите слово или выберите день.',
    'Type the text first, then tap the canvas': 'Сначала введите текст, затем нажмите на холст',
    'Type, then tap the sticker': 'Введите текст, затем нажмите на стикер',
    'Unarchive': 'Убрать из архива',
    'Unauthorized': 'Не авторизован',
    'Undo': 'Отменить',
    'Unmute': 'Включить звук',
    'Unmute notifications': 'Включить уведомления',
    'Unpinned': 'Откреплено',
    'Unsupported image': 'Неподдерживаемое изображение',
    'Unsupported media format': 'Неподдерживаемый формат медиа',
    'Up to': 'До',
    'upload failed': 'загрузка не удалась',
    'Upload failed': 'Не удалось загрузить',
    'Upload failed (': 'Не удалось загрузить (',
    'Use photo': 'Использовать фото',
    'Use your phone volume buttons': 'Используйте кнопки громкости телефона',
    'Video': 'Видео',
    'Video message deleted': 'Видеосообщение удалено',
    'Video message too short': 'Видеосообщение слишком короткое',
    'Video on mobile data': 'Видео в мобильной сети',
    'Video on Wi-Fi': 'Видео по Wi-Fi',
    'Videos': 'Видео',
    'View once': 'Одноразовый просмотр',
    'View once · sent': 'Одноразовый просмотр · отправлено',
    'View profile': 'Открыть профиль',
    'Views are visible again': 'Просмотры снова видны',
    'Visible for': 'Видно',
    'Voice': 'Голос',
    'Voice & video calls': 'Голосовые и видеозвонки',
    'Voice message': 'Голосовое сообщение',
    'Voice on mobile data': 'Голос в мобильной сети',
    'Voice on Wi-Fi': 'Голос по Wi-Fi',
    'Waiting for approval': 'Ожидает одобрения',
    'Watching anonymously': 'Смотрит анонимно',
    'White contour': 'Белый контур',
    'Wifi': 'Wi-Fi',
    'Wired headset': 'Проводная гарнитура',
    'Write a comment': 'Написать комментарий',
    'Yes': 'Да',
    'You': 'Вы',
    'You:': 'Вы:',
    'You · profile music': 'Вы · музыка профиля',
    'You will join this chat.': 'Вы присоединитесь к этому чату.',

    /* ---------------- update flow ---------------- */
    'Allow this app to install updates, then tap Update again': 'Разрешите приложению устанавливать обновления и нажмите «Обновить» ещё раз',
    'Checking for the update…': 'Проверка обновления…',
    'Could not check for the update — opening the downloads page': 'Не удалось проверить обновление — открываем страницу загрузок',
    'Could not start the update — opening the downloads page': 'Не удалось начать обновление — открываем страницу загрузок',

    /* ---------------- common server errors ---------------- */
    'Admins only': 'Только для админов',
    'Already a member': 'Уже участник',
    'Bad session id': 'Неверный идентификатор сеанса',
    'Bad status duration': 'Неверная длительность статуса',
    'Bad tag': 'Неверная метка',
    'Bad upload id': 'Неверный идентификатор загрузки',
    'Birthday must be MM-DD or YYYY-MM-DD': 'День рождения должен быть в формате ММ-ДД или ГГГГ-ММ-ДД',
    'Cannot change own role': 'Нельзя изменить свою роль',
    'Cannot chat with yourself': 'Нельзя написать самому себе',
    'Cannot remove DM member': 'Нельзя удалить участника личного чата',
    'Chat no longer exists': 'Чат больше не существует',
    'Chat not found': 'Чат не найден',
    'Cloud password must be 4-200 characters': 'Облачный пароль должен быть от 4 до 200 символов',
    'Discussion needs a group': 'Для обсуждения нужна группа',
    'Emoji required': 'Требуется эмодзи',
    'Empty upload': 'Пустая загрузка',
    'Folder link not found': 'Ссылка на папку не найдена',
    'Folder no longer exists': 'Папка больше не существует',
    'Folder not found': 'Папка не найдена',
    'Give the highlight a name': 'Дайте подборке название',
    'Give the pack a name': 'Дайте набору название',
    'Give the topic a name': 'Дайте теме название',
    'Group not found': 'Группа не найдена',
    'Highlight not found': 'Подборка не найдена',
    'Invalid chat type': 'Неверный тип чата',
    'Invalid subscription': 'Неверная подписка',
    'Invite link has been used up': 'Ссылка-приглашение использована',
    'Invite link has expired': 'Срок действия ссылки-приглашения истёк',
    'Invite link is invalid': 'Неверная ссылка-приглашение',
    'Live streams are for channels': 'Прямые трансляции доступны только каналам',
    'Maximum 20 folders': 'Максимум 20 папок',
    'Message is empty': 'Сообщение пустое',
    'Message not found': 'Сообщение не найдено',
    'New password must be 6-200 characters': 'Новый пароль должен быть от 6 до 200 символов',
    'No pending request': 'Нет ожидающего запроса',
    'Not a member': 'Вы не участник',
    'Not found': 'Не найдено',
    'Not your media': 'Это не ваше медиа',
    'Not your story': 'Это не ваша история',
    'Only a channel has a discussion group': 'Группа обсуждения есть только у канала',
    'Only gradient backgrounds are accepted': 'Принимаются только градиентные фоны',
    'Owner cannot be removed': 'Владельца нельзя удалить',
    'Pack name required': 'Требуется название набора',
    'Pack not found': 'Набор не найден',
    'Passcode must be 4-8 digits': 'Код-пароль должен состоять из 4–8 цифр',
    'Password must be 6-200 characters': 'Пароль должен быть от 6 до 200 символов',
    'Photo must be PNG, JPEG or WebP': 'Фото должно быть PNG, JPEG или WebP',
    'Photo not found': 'Фото не найдено',
    'Photo too large': 'Фото слишком большое',
    'Pick at least one of your stories': 'Выберите хотя бы одну свою историю',
    'Pick one of the options': 'Выберите один из вариантов',
    'Pick a track you uploaded': 'Выберите загруженный вами трек',
    'Push is not configured': 'Push не настроен',
    'Session not found': 'Сеанс не найден',
    'Shortcode must be 2-24 letters, digits or _': 'Короткий код должен состоять из 2–24 букв, цифр или _',
    'Sticker media required': 'Требуется медиа стикера',
    'Story media must be a photo or video you uploaded': 'Медиа истории должно быть загруженным вами фото или видео',
    'Story not found': 'История не найдена',
    'Tags are only available in Saved Messages': 'Метки доступны только в «Избранном»',
    'That shortcode already exists in the pack': 'Такой короткий код уже есть в наборе',
    'The built-in pack cannot be removed': 'Встроенный набор нельзя удалить',
    'The owner cannot be changed': 'Владельца нельзя изменить',
    'The timer applies to one-to-one chats': 'Таймер применяется только к личным чатам',
    'This call is full': 'В этом звонке нет свободных мест',
    'This channel has no discussion group': 'У этого канала нет группы обсуждения',
    'This story has no poll': 'В этой истории нет опроса',
    'Too many uploads. Try again in ': 'Слишком много загрузок. Повторите через ',
    'Topic not found': 'Тема не найдена',
    'Topics are for groups': 'Темы доступны только группам',
    'Topics are not enabled': 'Темы не включены',
    'Track too large': 'Трек слишком большой',
    'Unknown badge': 'Неизвестный значок',
    'Unknown language': 'Неизвестный язык',
    'Unknown option': 'Неизвестный вариант',
    'Unknown profile colour': 'Неизвестный цвет профиля',
    'Unknown profile pattern': 'Неизвестный узор профиля',
    'Unknown story privacy': 'Неизвестная приватность истории',
    'Unknown value for ': 'Неизвестное значение для ',
    'Unknown wallpaper': 'Неизвестные обои',
    'Unsupported ': 'Неподдерживаемый ',
    'Upload bytes are gone': 'Файлы загрузки исчезли',
    'Upload exceeds the ': 'Загрузка превышает ',
    'Upload not found': 'Загрузка не найдена',
    'Upload too small': 'Загрузка слишком мала',
    'User not found': 'Пользователь не найден',
    'You must admin the group': 'Вы должны быть админом группы',
    'Saved Messages': 'Избранное',
    'your cloud': 'ваше облако',
    'online': 'в сети',
    'Your audio never leaves the device.': 'Ваш звук не покидает устройство.',
    'Add option': 'Добавить вариант',
    'Add a question': 'Добавьте вопрос',
    'Add at least two options': 'Добавьте хотя бы два варианта',
    'A poll needs at least two options': 'В опросе нужно хотя бы два варианта',
    'Could not play audio': 'Не удалось воспроизвести звук',
    'Could not play video': 'Не удалось воспроизвести видео',
    'Could not play video message': 'Не удалось воспроизвести видеосообщение',
    'Could not load text preview. Download the file instead.': 'Не удалось показать текст. Скачайте файл.',
    'Could not switch camera': 'Не удалось переключить камеру',
    'People & hands': 'Люди и руки',
    'Animals & nature': 'Животные и природа',
    'Food & drink': 'Еда и напитки',
    'Activity & sport': 'Активность и спорт',
    'Could not send sticker': 'Не удалось отправить стикер',
    'Could not send that GIF': 'Не удалось отправить этот GIF',
    'Animated sticker — it is uploaded as-is so the animation survives.': 'Анимированный стикер загружается как есть, поэтому анимация сохранится.',
    'Add to pack': 'Добавить в набор',
    'Background removed': 'Фон удалён',
    'Could not export the sticker': 'Не удалось сохранить стикер',
    'Any emoji or sticker': 'Любой эмодзи или стикер',
    'Members: @alex, @bob': 'Участники: @alex, @bob',
    'Any day': 'Любой день',
    'Both sides of this chat see this background.': 'Обе стороны этого чата видят этот фон.',
    'Could not prepare the photo': 'Не удалось подготовить фото',
    'Code scanned. Tap Save & reconnect.': 'Код отсканирован. Нажмите «Сохранить и переподключиться».',
    'Badge set': 'Значок установлен',
    'Badge cleared': 'Значок снят',
    'Animated emoji': 'Анимированные эмодзи',
    'A shortcode inserts the animated image into your message.': 'Короткий код вставляет анимированное изображение в сообщение.',
    'Could not play the track': 'Не удалось воспроизвести трек',
    'Already in a call': 'Вы уже в звонке',
    'Could not join the call': 'Не удалось присоединиться к звонку',
    'Could not share the screen': 'Не удалось показать экран',
    'Add story': 'Добавить историю',
    'A story poll needs a question and two options': 'Для опроса в истории нужны вопрос и два варианта',
    'Could not prepare the audio': 'Не удалось подготовить звук',
    'Filter by name or @username': 'Поиск по имени или @username',
    'Could not set up fingerprint unlock': 'Не удалось настроить разблокировку отпечатком',
    'Could not load the folder': 'Не удалось загрузить папку',
    'MB for video and files': 'МБ для видео и файлов',
    'Anyone with this link can copy the folder. Chats are not included — the link carries the filter, not the conversations.': 'Любой, у кого есть эта ссылка, может скопировать папку. Чаты не передаются — ссылка содержит только фильтр, а не переписку.',
    'Could not load the recording — check the connection': 'Не удалось загрузить запись — проверьте соединение',
    'Create group': 'Создать группу',
    'Create channel': 'Создать канал',
    'Exclude muted': 'Исключить без звука',
    'Share folder': 'Поделиться папкой',
    'permission denied': 'доступ запрещён',
    'After that, messages arrive even when Nest is closed.': 'После этого сообщения приходят, даже когда Nest закрыт.',
    'Update iOS to 16.4 or later to get background notifications': 'Обновите iOS до 16.4 или новее, чтобы получать фоновые уведомления',
    'Permission granted, but the browser refused a push subscription': 'Разрешение выдано, но браузер отклонил подписку на push',
    'Could not request notifications': 'Не удалось запросить уведомления',
    'Auto-download': 'Автозагрузка',
    'Connecting…': 'Подключение…',
    'Downloading…': 'Скачивание…',
    'Downloading update…': 'Скачивание обновления…',
    'Except…': 'Кроме…',
    'GIFs': 'GIF',
    'Incoming…': 'Входящий…',
    'Listening…': 'Слушаю…',
    'Loading…': 'Загрузка…',
    'Objects': 'Предметы',
    'Ocean': 'Океан',
    'Picture-in-Picture': 'Картинка в картинке',
    'Reply sent': 'Ответ отправлен',
    'Reply…': 'Ответ…',
    'Ringing…': 'Звоним…',
    'Saving…': 'Сохранение…',
    'Share…': 'Поделиться…',
    'Testing…': 'Проверка…',
    'Updating…': 'Обновление…',
    'Uploading…': 'Загрузка…',
    /* Dynamic labels and server-side validation. These are shown verbatim in toasts and in
       the auth card, so they need an exact translation rather than a rule. */
    'Story from': 'История от',
    'Topics (separate threads)': 'Темы (отдельные ветки)',
    'A channel cannot discuss into itself': 'Канал не может обсуждаться сам с собой',
    "A direct chat takes the person's photo": 'В личном чате используется фото собеседника',
    'A profile keeps up to 12 photos': 'В профиле может быть до 12 фото',
    'A quiz answer cannot be changed': 'Ответ викторины нельзя изменить',
    'Account password is wrong': 'Неверный пароль аккаунта',
    'Avatar must be PNG, JPEG or WebP': 'Аватар должен быть PNG, JPEG или WebP',
    'Avatar must be an image you uploaded': 'Аватар должен быть загруженным изображением',
    'Avatar too large': 'Аватар слишком большой',
    'Cannot delete this message': 'Нельзя удалить это сообщение',
    'Cannot edit this message': 'Нельзя изменить это сообщение',
    'Chunk exceeds the declared total': 'Фрагмент превышает заявленный общий размер',
    'Cloud password must be 4–200 characters': 'Облачный пароль должен быть от 4 до 200 символов',
    'Could not change password': 'Не удалось изменить пароль',
    'Could not create chat': 'Не удалось создать чат',
    'Current cloud password is wrong': 'Неверный текущий облачный пароль',
    'Current passcode is wrong': 'Неверный текущий код доступа',
    'Current password is wrong': 'Неверный текущий пароль',
    'DM has two members': 'В личном чате два участника',
    'Emoji not found': 'Эмодзи не найден',
    'Empty chunk': 'Пустой фрагмент',
    'Invite code is required': 'Требуется код приглашения',
    'Login failed': 'Не удалось войти',
    'Missing content type': 'Не указан тип содержимого',
    'New password must be 6–200 characters': 'Новый пароль должен быть от 6 до 200 символов',
    'Not visible to you': 'Недоступно для вас',
    'Only admins can clear history for everyone': 'Только администраторы могут очистить историю для всех',
    'Only audio files can be pinned': 'Закреплять можно только аудиофайлы',
    'Passcode must be 4–8 digits': 'Код доступа должен состоять из 4–8 цифр',
    'Password must be 6–200 characters': 'Пароль должен быть от 6 до 200 символов',
    'Photo must be an image you uploaded': 'Фото должно быть загруженным изображением',
    'Poll not found': 'Опрос не найден',
    'Privacy must be an object': 'Настройки приватности должны быть объектом',
    'Registration failed': 'Не удалось зарегистрироваться',
    'Shortcode must be 2–24 letters, digits or _': 'Короткий код должен быть из 2–24 букв, цифр или _',
    'Sticker not found': 'Стикер не найден',
    'Stickers must be PNG, WebP, JPEG, GIF, APNG or a short video': 'Стикеры должны быть PNG, WebP, JPEG, GIF, APNG или коротким видео',
    'That emoji cannot be used as a status': 'Это эмодзи нельзя использовать как статус',
    'That is this device. Use Log out instead.': 'Это текущее устройство. Используйте «Выйти».',
    'This message cannot be edited': 'Это сообщение нельзя изменить',
    'This message cannot be forwarded': 'Это сообщение нельзя переслать',
    'This pack is private': 'Этот набор стикеров приватный',
    'This poll is closed': 'Этот опрос закрыт',
    'Too many accounts from this network, try later': 'Слишком много аккаунтов из этой сети, попробуйте позже',
    'Too many attempts, wait 10 minutes': 'Слишком много попыток, подождите 10 минут',
    'Upload a sticker first': 'Сначала загрузите стикер',
    'Upload incomplete': 'Загрузка не завершена',
    'Use MP3, M4A, OGG or WAV': 'Используйте MP3, M4A, OGG или WAV',
    'Username already taken': 'Имя пользователя уже занято',
    'Username: 3–24 chars, a–z, 0–9, _': 'Имя пользователя: 3–24 символа, a–z, 0–9, _',
    'View-once media cannot be forwarded': 'Медиа с однократным просмотром нельзя переслать',
    'Wrong username or password': 'Неверное имя пользователя или пароль',
    /* Labels rendered inside a message bubble, which the DOM translator skips as a unit. */
    'Opened': 'Открыто',
    'Opening…': 'Открываем…',
    'edited': 'изменено',
    'error': 'ошибка',
    'quiz': 'викторина',
    'anonymous': 'анонимный',
    'closed': 'закрыт',
    'closes': 'закрывается',
    'Microphone unavailable': 'Микрофон недоступен',
    'This language is not supported for transcription': 'Этот язык не поддерживается для расшифровки',
    'author can no longer post': 'автор больше не может писать',
    'gone': 'удалено',
    'not a file': 'не файл',
    'packIds required': 'Требуется packIds',
    'too large': 'слишком большой',
    'unauthorized': 'требуется авторизация',
    /* Labels outside bubbles: dialogs, pickers, hints and form rows. */
    'General': 'Общее',
    'Name': 'Название',
    'Direct': 'Личные',
    'Size': 'Размер',
    'Colour': 'Цвет',
    'Tag': 'Метка',
    'Brush': 'Кисть',
    'Eraser': 'Ластик',
    'Icon (one emoji)': 'Значок (один эмодзи)',
    'Notifications': 'Уведомления',
    'Active sessions': 'Активные сеансы',
    'New poll': 'Новый опрос',
    'Multiple answers': 'Несколько ответов',
    'Anonymous vote': 'Анонимное голосование',
    'Quiz mode (one right answer, final)': 'Режим викторины (один верный ответ, без изменения)',
    'Close automatically': 'Закрыть автоматически',
    'Send as view-once': 'Отправить как одноразовое',
    'Hide with a spoiler': 'Скрыть под спойлером',
    'Send with effect': 'Отправить с эффектом',
    'The animation plays for everyone when the message arrives.': 'Анимация воспроизведётся у всех при получении сообщения.',
    'Or pick a date and time': 'Или выберите дату и время',
    'Sticker Studio': 'Студия стикеров',
    'Sticker tools': 'Инструменты стикера',
    'Move / crop': 'Сдвиг / обрезка',
    'Remove background': 'Удалить фон',
    'Delete message': 'Удалить сообщение',
    'Choose how to delete it.': 'Выберите, как удалить сообщение.',
    'Forward to…': 'Переслать…',
    'Hide sender name': 'Скрыть имя отправителя',
    'Remove caption': 'Удалить подпись',
    'Pinned messages': 'Закреплённые сообщения',
    'Send a reaction': 'Отправить реакцию',
    'A photo or a short video, visible for a day unless you choose otherwise.': 'Фото или короткое видео. Видно один день, если не выбрать другой срок.',
    'New story': 'Новая история',
    'Edit story': 'Изменить историю',
    'Highlights keep stories after they expire.': 'Подборки сохраняют истории после истечения срока.',
    'Join chat': 'Присоединиться к чату',
    '“Contacts” means people who share a chat with you.': '«Контакты» — это люди, у которых с вами есть общий чат.',
    'Stealth mode: watch stories anonymously': 'Режим невидимки: смотреть истории анонимно',
    'Confirm password': 'Подтвердите пароль',
    'Enter your account password to set a passcode.': 'Введите пароль аккаунта, чтобы установить код-пароль.',
    'Enter your passcode to continue.': 'Введите код-пароль, чтобы продолжить.',
    'Nest is locked': 'Nest заблокирован',
    'These settings apply to this device.': 'Эти настройки действуют только на этом устройстве.',
    'Separate tags with a space or a comma.': 'Разделяйте метки пробелом или запятой.',
    'travel ideas': 'идеи для путешествий',
    '… preview truncated': '… предпросмотр обрезан',
    'socket.io failed to load — retrying': 'Не удалось загрузить socket.io — повторяем попытку',
    'The app is installed locally. Enter the phone server’s tunnel address and, optionally, its home Wi-Fi address. The faster one is used automatically.': 'Приложение установлено локально. Укажите адрес туннеля сервера на телефоне и, при желании, его домашний адрес Wi-Fi. Автоматически выбирается более быстрый.',
    'This browser is already talking to the server that served the page. The fields below are used by the installed Android and desktop apps.': 'Этот браузер уже подключён к серверу, который открыл страницу. Поля ниже используются установленными приложениями для Android и компьютера.',
    'Camera unavailable': 'Камера недоступна',
    'just now': 'только что',
    'unknown': 'неизвестно',
    '(you)': '(вы)',
    '(owner)': '(владелец)',
    '(admin)': '(админ)',
    'Incoming call…': 'Входящий звонок…',
    'Incoming video call…': 'Входящий видеозвонок…',
    'Hold to record a video message; tap to switch to voice': 'Удерживайте для записи видеосообщения; нажмите, чтобы переключиться на голос',
    'Hold to record a voice message; tap to switch to video': 'Удерживайте для записи голосового сообщения; нажмите, чтобы переключиться на видео',
    'Headset': 'Гарнитура',
    'Phone': 'Телефон',
    'Only photos can be edited; videos go as they are': 'Редактировать можно только фото; видео отправляются как есть',
    'Create a group first; only groups you admin can hold comments.': 'Сначала создайте группу; комментарии могут быть только в группах, где вы администратор.',
    'Not a member of this chat': 'Вы не участник этого чата',
    'Only admins can post here': 'Здесь могут писать только администраторы',
    'Media required': 'Требуется медиафайл',
    'A poll needs a question and two options': 'Для опроса нужны вопрос и два варианта',
    'Sending links is restricted for you in this group': 'Отправка ссылок ограничена для вас в этой группе',
    'Unknown media': 'Неизвестный медиафайл',
    'That media is not yours': 'Этот медиафайл вам не принадлежит',
    'Calls are available in direct and group chats': 'Звонки доступны в личных и групповых чатах',
    'No one to call': 'Некому звонить',
    'This person does not accept calls from you': 'Этот человек не принимает от вас звонки',
    'Everyone is offline': 'Все не в сети',
    'Member': 'Участник',
    'Someone': 'Кто-то',
    'Deleted message': 'Удалённое сообщение',
    'Deleted user': 'Удалённый пользователь',
    'Forwarded from a deleted user': 'Переслано от удалённого пользователя',
    'GIF unavailable': 'GIF недоступен',
    'Forbidden': 'Доступ запрещён',
    'This message was opened once': 'Это сообщение можно открыть только один раз',
    'This account has a cloud password': 'У аккаунта установлен облачный пароль',
    'You are already in a call': 'Вы уже в звонке',
    'Someone is already in a call': 'Кто-то уже в звонке',
    'Forward failed': 'Не удалось переслать',
    'Server error': 'Ошибка сервера',
    'No builds here': 'Здесь нет сборок',
    'Bad artifact name': 'Недопустимое имя файла',
    'No such build': 'Такой сборки нет',
    'Nest Basics': 'Основы Nest',
    'Unknown device': 'Неизвестное устройство',
    'Firefox on Android': 'Firefox на Android',
    'Browser': 'Браузер',
    'System': 'Система',
    'Auth required': 'Требуется вход'
  };

  var RULES = [
    /* A person can be called "You", so these never special-case that display name. The own
       profile uses the explicit key "Your profile" where the app knows it is the viewer. */
    [/^(.+)'s profile · (.+)$/, function (m) {
      return 'Профиль: ' + m[1] + ' · ' + translateText(m[2]);
    }],
    [/^(.+)'s profile$/, function (m) {
      return 'Профиль: ' + m[1];
    }],
    [/^Reply to (.+)$/, function (m) { return 'Ответ: ' + m[1]; }],
    [/^Shared by (.+)$/, function (m) { return 'Поделился(ась): ' + m[1]; }],
    [/^@(\S+) · (owner|admin|member)$/, function (m) {
      var role = { owner: 'владелец', admin: 'админ', member: 'участник' }[m[2]];
      return '@' + m[1] + ' · ' + role;
    }],
    [/^(.+) is typing…$/, function (m) { return m[1] + ' печатает…'; }],
    [/^(.+) is typing\.\.\.$/, function (m) { return m[1] + ' печатает…'; }],
    [/^New version (.+) — reload$/, function (m) { return 'Новая версия ' + m[1] + ' — перезагрузить'; }],
    [/^Poll: (.+)$/, function (m) { return 'Опрос: ' + m[1]; }],
    [/^You: (.+)$/, function (m) { return 'Вы: ' + m[1]; }],
    [/^Forwarded from (.+)$/, function (m) { return 'Переслано от ' + m[1]; }],
    [/^Voice message · (.+)$/, function (m) { return 'Голосовое сообщение · ' + m[1]; }],
    [/^Scheduled for (.+)$/, function (m) { return 'Запланировано на ' + m[1]; }],
    [/^Sent (\d+) attachments?$/, function (m) {
      return 'Отправлено ' + m[1] + ' ' + plural(Number(m[1]), 'вложение', 'вложения', 'вложений');
    }],
    [/^Ended (\d+) sessions?$/, function (m) {
      return 'Завершено ' + m[1] + ' ' + plural(Number(m[1]), 'сеанс', 'сеанса', 'сеансов');
    }],
    [/^Set status to (.+) for (.+)$/, function (m) { return 'Установить статус ' + m[1] + ' для ' + m[2]; }],
    [/^Active: (.+)$/, function (m) { return 'Активно: ' + translateText(m[1]); }],
    [/^Fastest: (.+)$/, function (m) { return 'Самый быстрый: ' + m[1]; }],
    [/^Camera unavailable: (.+)$/, function (m) { return 'Камера недоступна: ' + translateText(m[1]); }],
    [/^No answer from (.+)$/, function (m) { return 'Нет ответа от ' + m[1]; }],
    [/^Slow mode: (.+)$/, function (m) { return 'Медленный режим: ' + translateText(m[1]); }],
    [/^Types: (.+)$/, function (m) {
      var types = { dm: 'Личные', group: 'Группы', channel: 'Каналы' };
      return 'Типы: ' + m[1].split(', ').map(function (t) { return types[t] || translateText(t); }).join(', ');
    }],
    [/^Jump to (.+)$/, function (m) { return 'Перейти к ' + m[1]; }],
    [/^Reaction (.+), (\d+)$/, function (m) {
      return 'Реакция ' + (m[1] === 'sticker' ? 'стикер' : m[1]) + ', ' + m[2];
    }],
    [/^Option (\d+)$/, function (m) { return 'Вариант ' + m[1]; }],
    [/^Profile colour (.+)$/, function (m) { return 'Цвет профиля ' + m[1]; }],
    [/^Colour (.+)$/, function (m) { return 'Цвет ' + m[1]; }],
    [/^Members: (.+)$/, function (m) { return 'Участники: ' + m[1]; }],
    [/^New chat: (.+)$/, function (m) { return 'Новый чат: ' + m[1]; }],
    [/^A call here is limited to (\d+) people$/, function (m) {
      return 'В этом чате можно собрать до ' + m[1] + ' человек';
    }],
    [/^Messages will self-destruct after (.+)$/, function (m) {
      return 'Сообщения исчезнут через ' + translateText(m[1]);
    }],
    [/^Upload failed at (.+) — check the connection$/, function (m) {
      return 'Загрузка прервалась на ' + translateText(m[1]) + ' — проверьте соединение';
    }],
    [/^Upload failed at (.+)$/, function (m) { return 'Загрузка прервалась на ' + translateText(m[1]); }],
    [/^Freed (.+)$/, function (m) { return 'Освобождено ' + translateText(m[1]); }],
    [/^Could not load the recording \((\d+)\)$/, function (m) {
      return 'Не удалось загрузить запись (' + m[1] + ')';
    }],
    [/^Reply failed: (.+)$/, function (m) { return 'Не удалось ответить: ' + translateText(m[1]); }],
    [/^A queued message could not be sent: (.+)$/, function (m) {
      return 'Не удалось отправить отложенное сообщение: ' + translateText(m[1]);
    }],
    [/^Transcription failed: (.+)$/, function (m) { return 'Не удалось распознать: ' + translateText(m[1]); }],
    [/^HTTP (\d+)$/, function (m) { return 'Ошибка HTTP ' + m[1]; }],
    /* A device label comes from the browser or the person who named their Bluetooth headset,
       so it is never translated; only the surrounding status words are interface text. */
    [/^Audio: (.+) disconnected$/, function (m) { return 'Аудио: ' + m[1] + ' отключён'; }],
    [/^Audio: (.+)$/, function (m) { return 'Аудио: ' + m[1]; }],
    [/^(\d+) on the call · (.+)$/, function (m) {
      return m[1] + ' в звонке · ' + translateText(m[2]);
    }],
    [/^Self-destruct: (.+)$/, function (m) { return 'Самоуничтожение: ' + translateText(m[1]); }],
    [/^Nest folder: (.+)$/, function (m) { return 'Папка Nest: ' + m[1]; }],
    [/^React (.+)$/, function (m) { return 'Реакция ' + m[1]; }],
    [/^Calling (\d+) people([:…])$/, function (m) {
      return 'Вызов: ' + m[1] + ' ' + plural(Number(m[1]), 'человек', 'человека', 'человек') + (m[2] === ':' ? ':' : '…');
    }],
    [/^Send (\d+) attachments?$/, function (m) {
      return 'Отправить ' + m[1] + ' ' + plural(Number(m[1]), 'вложение', 'вложения', 'вложений');
    }],
    [/^(\d+) members?$/, function (m) { return m[1] + ' ' + plural(Number(m[1]), 'участник', 'участника', 'участников'); }],
    [/^(\d+) subscribers?$/, function (m) { return m[1] + ' ' + plural(Number(m[1]), 'подписчик', 'подписчика', 'подписчиков'); }],
    [/^(\d+) people$/, function (m) { return m[1] + ' ' + plural(Number(m[1]), 'человек', 'человека', 'человек'); }],
    [/^(\d+) votes?$/, function (m) { return m[1] + ' ' + plural(Number(m[1]), 'голос', 'голоса', 'голосов'); }],
    [/^(\d+) comments?$/, function (m) {
      return m[1] + ' ' + plural(Number(m[1]), 'комментарий', 'комментария', 'комментариев');
    }],
    [/^(\d+)s$/, function (m) { return m[1] + ' с'; }],
    [/^(\d+)m$/, function (m) { return m[1] + ' мин'; }],
    [/^(\d+) tagged messages?$/, function (m) {
      return m[1] + ' ' + plural(Number(m[1]), 'сообщение', 'сообщения', 'сообщений') + ' с меткой';
    }],
    [/^(.+) — (\d+) (?:story|stories)$/, function (m) {
      return m[1] + ' — ' + m[2] + ' ' + plural(Number(m[2]), 'история', 'истории', 'историй');
    }],
    [/^(.+) · online$/, function (m) { return m[1] + ' · в сети'; }],
    [/^(.+) · last seen (.+)$/, function (m) {
      return m[1] + ' · был(а) в сети ' + translateText(m[2]);
    }],
    [/^(.+) · profile music$/, function (m) {
      return m[1] + ' · музыка профиля';
    }],
    [/^🔒 secret · (.+)$/, function (m) { return '🔒 секретный · ' + translateText(m[1]); }],
    [/^(.+) effect — send now$/, function (m) {
      return 'Эффект «' + translateText(m[1]) + '» — отправить сейчас';
    }],
    [/^(\d+) online$/, function (m) { return m[1] + ' в сети'; }],
    [/^(\d+) (?:views?|просмотров)$/, function (m) { return m[1] + ' ' + plural(Number(m[1]), 'просмотр', 'просмотра', 'просмотров'); }],
    [/^(\d+) (?:photos?|фото)$/, function (m) { return m[1] + ' ' + plural(Number(m[1]), 'фото', 'фото', 'фото'); }],
    [/^(\d+) (?:videos?|видео)$/, function (m) { return m[1] + ' ' + plural(Number(m[1]), 'видео', 'видео', 'видео'); }],
    [/^(\d+) (?:files?|файлов)$/, function (m) { return m[1] + ' ' + plural(Number(m[1]), 'файл', 'файла', 'файлов'); }],
    [/^(\d+) (?:messages?|сообщений)$/, function (m) { return m[1] + ' ' + plural(Number(m[1]), 'сообщение', 'сообщения', 'сообщений'); }],
    [/^(\d+) min ago$/, function (m) { return m[1] + ' мин назад'; }],
    [/^(\d+) h ago$/, function (m) { return m[1] + ' ч назад'; }],
    [/^last seen (.+)$/, function (m) { return 'был(а) в сети ' + translateText(m[1]); }],
    [/^seen (.+)$/, function (m) { return 'был(а) ' + translateText(m[1]); }],
    [/^quoting “(.+)”$/, function (m) { return 'цитата «' + m[1] + '»'; }],
    [/^in (\d+) min$/, function (m) { return 'через ' + m[1] + ' мин'; }],
    [/^in (\d+) h$/, function (m) { return 'через ' + m[1] + ' ч'; }],
    [/^in (\d+) days?$/, function (m) { return 'через ' + m[1] + ' ' + plural(Number(m[1]), 'день', 'дня', 'дней'); }],
    [/^in (\d+) weeks?$/, function (m) { return 'через ' + m[1] + ' ' + plural(Number(m[1]), 'неделю', 'недели', 'недель'); }],
    [/^In (\d+) min$/, function (m) { return 'Через ' + m[1] + ' мин'; }],
    [/^In (\d+) h$/, function (m) { return 'Через ' + m[1] + ' ч'; }],
    [/^(\d+) (s|min|h|d)$/, function (m) {
      var unit = { s: 'с', min: 'мин', h: 'ч', d: 'д' }[m[2]];
      return m[1] + ' ' + unit;
    }],
    [/^Showing (.+)$/, function (m) { return 'Показано: ' + translateText(m[1]); }],
    [/^Edit “(.+)”$/, function (m) { return 'Изменить «' + m[1] + '»'; }],
    [/^Nobody matches “(.+)”$/, function (m) { return 'Никого не найдено «' + m[1] + '»'; }],
    [/^(.+) · this device$/, function (m) { return m[1] + ' · это устройство'; }],
    [/^(.+) joined via invite link$/, function (m) { return m[1] + ' присоединился по ссылке-приглашению'; }],
    [/^(.+) joined the group$/, function (m) { return m[1] + ' присоединился к группе'; }],
    [/^(.+) left$/, function (m) { return m[1] + ' вышел'; }],
    [/^(.+) added (.+)$/, function (m) { return m[1] + ' добавил(а) ' + m[2]; }],
    [/^(.+) created the group$/, function (m) { return m[1] + ' создал(а) группу'; }],
    [/^(.+) created the channel$/, function (m) { return m[1] + ' создал(а) канал'; }],
    [/^(.+) cleared the history$/, function (m) { return m[1] + ' очистил(а) историю'; }],
    [/^Slow mode is on: one message every (.+)$/, function (m) { return 'Медленный режим включён: одно сообщение каждые ' + translateText(m[1]); }],
    [/^Slow mode is off$/, function () { return 'Медленный режим выключен'; }],
    [/^Topics enabled$/, function () { return 'Темы включены'; }],
    [/^Topics disabled$/, function () { return 'Темы выключены'; }],
    [/^Live stream started$/, function () { return 'Прямая трансляция началась'; }],
    [/^Live stream ended$/, function () { return 'Прямая трансляция завершилась'; }],
    [/^Missed (audio|video) call$/, function (m) { return 'Пропущенный ' + (m[1] === 'video' ? 'видеозвонок' : 'аудиозвонок'); }],
    [/^Declined (audio|video) call$/, function (m) { return 'Отклонённый ' + (m[1] === 'video' ? 'видеозвонок' : 'аудиозвонок'); }],
    [/^Cancelled (audio|video) call$/, function (m) { return 'Отменённый ' + (m[1] === 'video' ? 'видеозвонок' : 'аудиозвонок'); }],
    [/^(Audio|Video) call · (.+)$/, function (m) { return (m[1] === 'Video' ? 'Видеозвонок' : 'Аудиозвонок') + ' · ' + translateText(m[2]); }],
    [/^(\d+) people · (.+)$/, function (m) { return m[1] + ' ' + plural(Number(m[1]), 'человек', 'человека', 'человек') + ' · ' + translateText(m[2]); }],
    [/^Story from (.+)$/, function (m) { return 'История от ' + m[1]; }],
    [/^(.+) of media, plus (.+) of database\.$/, function (m) {
      return translateText(m[1]) + ' медиа и ' + translateText(m[2]) + ' базы данных.';
    }],
    [/^([\d.]+) (B|KB|MB|GB)$/, function (m) {
      var unit = { B: 'Б', KB: 'КБ', MB: 'МБ', GB: 'ГБ' }[m[2]];
      return m[1] + ' ' + unit;
    }],
    [/^File too large \(max (.+) MB\)$/, function (m) { return 'Файл слишком большой (макс. ' + m[1] + ' МБ)'; }],
    [/^Sticker too large \(max (.+) MB\)$/, function (m) { return 'Стикер слишком большой (макс. ' + m[1] + ' МБ)'; }],
    [/^(.+) is too large \(max (.+)\)$/, function (m) {
      return m[1] + ' слишком большой (макс. ' + translateText(m[2]) + ')';
    }],
    [/^Too many uploads\. Try again in (.+) min\.$/, function (m) { return 'Слишком много загрузок. Повторите через ' + m[1] + ' мин.'; }],
    [/^Unknown value for (.+)$/, function (m) {
      var key = { phone: 'телефона', lastSeen: 'времени последнего визита', photos: 'фото', calls: 'звонков', forwards: 'пересылки', birthday: 'дня рождения', stories: 'историй', privacy: 'приватности' }[m[1]] || m[1];
      return 'Неизвестное значение для ' + key;
    }],
    [/^Unsupported (.+) type: (.+)$/, function (m) {
      var kind = { photo: 'фото', video: 'видео', voice: 'голосового сообщения', audio: 'аудио', file: 'файла', sticker: 'стикера' }[m[1]] || m[1];
      return 'Неподдерживаемый тип ' + kind + ': ' + m[2];
    }],
    [/^Upload exceeds the (.+) MB ceiling$/, function (m) { return 'Загрузка превышает предел ' + m[1] + ' МБ'; }],
    [/^Sending (photo|video|voice|audio|file|sticker) is restricted for you in this group$/, function (m) {
      var kind = { photo: 'фото', video: 'видео', voice: 'голосовых сообщений', audio: 'аудио', file: 'файлов', sticker: 'стикеров' }[m[1]] || m[1];
      return 'Отправка ' + kind + ' ограничена для вас в этой группе';
    }],
    [/^(?:A )?group (video )?call is limited to (\d+) people on this server$/, function (m) {
      var noun = plural(Number(m[2]), 'человека', 'человек', 'человек');
      return (m[1] ? 'В групповом видеозвонке' : 'В групповом звонке') + ' может быть не более ' + m[2] + ' ' + noun + ' на этом сервере';
    }],
    [/^(\d+) of (\d+)$/, function (m) { return m[1] + ' из ' + m[2]; }],
    [/^(\d+) unread$/, function (m) { return m[1] + ' ' + plural(Number(m[1]), 'непрочитанное', 'непрочитанных', 'непрочитанных'); }]
  ];

  var lang = 'en';

  function plural(n, one, few, many) {
    var a = Math.abs(n) % 100;
    var b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b > 1 && b < 5) return few;
    if (b === 1) return one;
    return many;
  }

  function storedLanguage() {
    try {
      var value = localStorage.getItem(STORAGE_KEY);
      return value === 'ru' || value === 'en' ? value : null;
    } catch (err) {
      return null;
    }
  }

  function detectLanguage() {
    var stored = storedLanguage();
    if (stored) return stored;
    var nav = (navigator.language || navigator.userLanguage || '').toLowerCase();
    return nav.indexOf('ru') === 0 ? 'ru' : 'en';
  }

  /* Collapse runs of whitespace so a label split across lines still matches its dictionary
     entry, while leaving the original leading/trailing space intact for inline elements. */
  function translateText(text) {
    if (lang !== 'ru' || !text) return text;
    var match = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
    if (!match) return text;
    var core = match[2];
    if (!core) return text;
    var key = core.replace(/\s+/g, ' ').trim();
    if (Object.prototype.hasOwnProperty.call(DICT, key)) return match[1] + DICT[key] + match[3];
    for (var i = 0; i < RULES.length; i += 1) {
      var rule = RULES[i][0];
      if (rule.test(key)) {
        var out = key.replace(rule, function () {
          return RULES[i][1](Array.prototype.slice.call(arguments));
        });
        return match[1] + out + match[3];
      }
    }
    return text;
  }

  /* Everything that belongs to the people using the app rather than to the app itself. A
     message that says "Delete" must stay a message; a caption must keep its author's words. */
  var USER_CONTENT = [
    '.bubble', '.msg-text', '.msg-media', '.msg-comments', '.album-grid',
    '.ci-title', '.ci-preview', '.avatar', '.profile-name', '.profile-bio',
    '.profile-status', '.profile-birthday', '.story-label', '.sv-caption', '#svCaption',
    '.sv-poll-q', '.sv-poll-opt', '.sv-poll-opt span',
    '.poll', '.poll-q', '.poll-opt', '.poll-label', '.poll-note',
    '.sv-name', '#svName', '.msg-name', '.reply-quote', '.reply-quote-part', '.fw', '.quote',
    '.file-name', '.preview-name', '.audio-title', '.mg-title', '.mini-title', '.mini-sub',
    '.pt-title', '.pt-sub', '.topic-title', '.link-row',
    '.discussion-name', '.call-reaction-who', '.tile-name',
    '.li-title', '.li-sub', '.chat-title', '#replyText', '.transcribe-out',
    '.pip-name', '.call-name', '.discussion-post-text', '.discussion-text',
    '[data-no-i18n]'
  ].join(',');

  var SKIP_TAGS = /^(SCRIPT|STYLE|NOSCRIPT|CODE|PRE|SVG|PATH|CIRCLE|LINE|RECT|POLYGON)$/;

  function skipElement(el) {
    if (!el || !el.closest) return true;
    if (SKIP_TAGS.test(el.tagName || '')) return true;
    if (el.isContentEditable) return true;
    try {
      if (el.closest(USER_CONTENT)) return true;
    } catch (err) {
      return false;
    }
    return false;
  }

  function translateAttributes(el) {
    if (skipElement(el)) return;
    ['placeholder', 'title', 'aria-label'].forEach(function (name) {
      if (!el.hasAttribute || !el.hasAttribute(name)) return;
      var value = el.getAttribute(name);
      var next = translateText(value);
      if (next !== value) el.setAttribute(name, next);
    });
  }

  function translateNode(node) {
    if (lang !== 'ru' || !node) return;
    if (node.nodeType === 3) {
      var parent = node.parentElement;
      if (skipElement(parent)) return;
      if (parent && parent.tagName === 'TEXTAREA') return;
      var value = node.nodeValue;
      var next = translateText(value);
      if (next !== value) node.nodeValue = next;
      return;
    }
    if (node.nodeType !== 1) return;
    if (skipElement(node)) return;
    translateAttributes(node);
    var walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode: function (child) {
        if (child.nodeType === 1) {
          /* A textarea's child text is the value being typed, never a label. Its placeholder
             still needs translating, so do that and then refuse to walk inside. */
          if (child.tagName === 'TEXTAREA') {
            translateAttributes(child);
            return NodeFilter.FILTER_REJECT;
          }
          if (skipElement(child)) return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var current;
    while ((current = walker.nextNode())) {
      if (current.nodeType === 1) translateAttributes(current);
      else {
        if (current.parentElement && current.parentElement.tagName === 'TEXTAREA') continue;
        var text = current.nodeValue;
        var translated = translateText(text);
        if (translated !== text) current.nodeValue = translated;
      }
    }
  }

  var observer = null;

  function observe() {
    if (observer || typeof MutationObserver === 'undefined' || !document.body) return;
    observer = new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i += 1) {
        var record = records[i];
        if (record.type === 'characterData') translateNode(record.target);
        else if (record.type === 'attributes') translateAttributes(record.target);
        else {
          for (var j = 0; j < record.addedNodes.length; j += 1) translateNode(record.addedNodes[j]);
        }
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['placeholder', 'title', 'aria-label']
    });
  }

  function apply() {
    if (lang !== 'ru') return;
    document.documentElement.lang = 'ru';
    translateNode(document.body);
    observe();
  }

  function setLanguage(next, options) {
    var value = next === 'ru' ? 'ru' : 'en';
    var opts = options || {};
    if (opts.store !== false) {
      try { localStorage.setItem(STORAGE_KEY, value); } catch (err) { /* private mode */ }
    }
    if (value === lang) return;
    lang = value;
    if (opts.reload) {
      location.reload();
      return;
    }
    apply();
  }

  function locale() {
    return lang === 'ru' ? 'ru-RU' : undefined;
  }

  lang = detectLanguage();

  window.NestI18n = {
    get language() { return lang; },
    storedLanguage: storedLanguage,
    detectLanguage: detectLanguage,
    setLanguage: setLanguage,
    locale: locale,
    translateText: translateText,
    apply: apply
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', apply, { once: true });
  } else {
    apply();
  }
}());
