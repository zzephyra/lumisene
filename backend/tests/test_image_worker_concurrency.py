import asyncio

import pytest
from app.workers.image_generation import _execute_queued


@pytest.mark.asyncio
async def test_image_worker_executes_two_requests_together_without_exceeding_limit():
    class Service:
        queued = [1, 2, 3]
        running = 0
        peak = 0
        finished = []
        both_started = asyncio.Event()

        async def queued_ids(self, limit):
            assert limit == 2
            tasks, self.queued = self.queued[:limit], self.queued[limit:]
            return tasks

        async def execute(self, task):
            self.running += 1
            self.peak = max(self.peak, self.running)
            if self.running == 2:
                self.both_started.set()
            if task in [1, 2]:
                # Serial execution would time out here, so this verifies real overlap.
                await asyncio.wait_for(self.both_started.wait(), 1)
            await asyncio.sleep(0)
            self.finished.append(task)
            self.running -= 1

    service = Service()
    assert await _execute_queued(service, 2)
    assert service.peak == 2 and sorted(service.finished) == [1, 2]
    assert await _execute_queued(service, 2)
    assert service.finished[-1] == 3 and service.peak == 2
    assert not await _execute_queued(service, 2)
