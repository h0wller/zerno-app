// Local-only transport fixture: the first request hangs until its process exits.
import http from 'node:http';
process.once('message', ({ notification }) => {
  const request = http.get(notification.url, response => {
    response.resume();
    response.once('end', () => process.send({ status: 'accepted' }, () => process.exit(0)));
  });
  request.on('error', () => process.exit(1));
});
process.once('disconnect', () => process.exit(1));
