export function handleUnsupportedContentEncoding(error, res) {
  if (error?.type !== 'encoding.unsupported') return false;
  res.status(415).json({
    error: 'Неподдерживаемое кодирование тела запроса',
    code: 'UNSUPPORTED_CONTENT_ENCODING'
  });
  return true;
}

export function apiErrorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  if (!req.path?.startsWith('/api/')) return next(error);

  if (handleUnsupportedContentEncoding(error, res)) return;

  if (error?.type === 'entity.parse.failed') {
    return res.status(400).json({
      error: 'Некорректный JSON',
      code: 'INVALID_JSON'
    });
  }

  if (error?.type === 'entity.too.large') {
    return res.status(413).json({
      error: 'Тело запроса слишком большое',
      code: 'PAYLOAD_TOO_LARGE'
    });
  }

  console.error('[API error]', error);
  return res.status(500).json({
    error: 'Внутренняя ошибка сервера'
  });
}
