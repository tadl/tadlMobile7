import { fakeAsync, flushMicrotasks } from '@angular/core/testing';
import { Subject, of } from 'rxjs';
import { UserApiQueueService } from './user-api-queue.service';

describe('UserApiQueueService', () => {
  it('keeps a cancelled waiter behind its predecessor and lets a different account proceed', fakeAsync(() => {
    const queue = new UserApiQueueService();
    const first = new Subject<void>();
    const started: string[] = [];
    const run = (id: string, label: string) => queue.run(id, () => {
      started.push(label);
      return label === 'A' ? first : of(undefined);
    }).subscribe();
    run('one', 'A');
    flushMicrotasks();
    run('one', 'B').unsubscribe();
    flushMicrotasks();
    run('one', 'C');
    run('two', 'D');
    flushMicrotasks();
    expect(started).toEqual(['A', 'D']);
    first.complete();
    flushMicrotasks();
    expect(started).toEqual(['A', 'D', 'C']);
  }));
});
