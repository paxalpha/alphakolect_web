// Preloaded into the worker process by one test (F-11): keeps the libuv thread pool busy, so that an asynchronous file write is
// still waiting when the process exits. With UV_THREADPOOL_SIZE=1 every write queues behind one of these hashes. Each hash
// is long (about a second) so that closing the database connections, which needs no pool thread, ends well before the write.
import { pbkdf2 } from 'node:crypto';

const spin = () => pbkdf2('busy', 'busy', 1_000_000, 64, 'sha512', spin);
spin();
spin();
