use std::future::{poll_fn, Future};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::pin::pin;
use std::task::Poll;

#[cfg(panic = "abort")]
compile_error!("HMS request and worker isolation require panic = \"unwind\"");

/// A panic is never evidence that a write failed or is safe to repeat.
/// The process hook records only a fixed diagnostic. Discard the payload here.
#[derive(Debug)]
pub struct TaskPanicked;

/// Poll one independent request or worker operation in its current task.
/// Dropping the caller cancels the operation as usual. After a panic, discard
/// the future without polling it again. No rollback or retry is implied.
pub async fn isolate_task<F: Future>(operation: F) -> Result<F::Output, TaskPanicked> {
    let mut operation = pin!(operation);
    poll_fn(
        |cx| match catch_unwind(AssertUnwindSafe(|| operation.as_mut().poll(cx))) {
            Ok(poll) => poll.map(Ok),
            Err(_) => Poll::Ready(Err(TaskPanicked)),
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use std::future::pending;
    use std::sync::Arc;

    use super::*;

    #[tokio::test]
    async fn cancelling_the_owner_drops_the_operation_without_a_detached_task() {
        let owner = Arc::new(());
        let lease = Arc::downgrade(&owner);
        let mut task = Box::pin(isolate_task(async move {
            let _owner = owner;
            pending::<()>().await;
        }));
        poll_fn(|cx| {
            assert!(task.as_mut().poll(cx).is_pending());
            Poll::Ready(())
        })
        .await;
        assert!(lease.upgrade().is_some());
        drop(task);
        assert!(lease.upgrade().is_none());
    }
}
