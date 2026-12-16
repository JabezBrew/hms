//! Bound only the time an extractor waits for the next request bytes. Never
//! race a handler or database transaction against an upload timer.

use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use axum::body::{Body, Bytes, HttpBody};
use axum::extract::Request;
use axum::http::{header::CACHE_CONTROL, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use hyper::body::{Frame, SizeHint};
use tokio::time::{sleep, Instant, Sleep};

use crate::error::ApiError;

const BODY_IDLE_LIMIT: Duration = Duration::from_secs(10);

pub(super) async fn run(request: Request, next: Next) -> Response {
    run_with_limit(request, next, BODY_IDLE_LIMIT).await
}

async fn run_with_limit(request: Request, next: Next, limit: Duration) -> Response {
    if request.body().is_end_stream() {
        return next.run(request).await;
    }
    let expired = Arc::new(AtomicBool::new(false));
    let request = request.map(|inner| {
        Body::new(IdleBody {
            inner,
            limit,
            timer: None,
            expired: expired.clone(),
        })
    });
    // Some routes translate JsonRejection into their own validation errors.
    // Wait for normal completion. Never overwrite an access denial or success.
    let response = next.run(request).await;
    if expired.load(Ordering::Relaxed)
        && matches!(
            response.status(),
            StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY
        )
    {
        return (
            [(CACHE_CONTROL, "no-store")],
            ApiError {
                status: StatusCode::REQUEST_TIMEOUT,
                code: "request_body_timeout",
                message: "The request body stopped arriving.",
                details: serde_json::json!({}),
            },
        )
            .into_response();
    }
    response
}

struct IdleBody {
    inner: Body,
    limit: Duration,
    timer: Option<Pin<Box<Sleep>>>,
    expired: Arc<AtomicBool>,
}

impl HttpBody for IdleBody {
    type Data = Bytes;
    type Error = axum::Error;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Self::Error>>> {
        if self.expired.load(Ordering::Relaxed) {
            return Poll::Ready(None);
        }

        let frame = Pin::new(&mut self.inner).poll_frame(cx);
        let waiting = match &frame {
            Poll::Pending => true,
            Poll::Ready(Some(Ok(frame))) => frame.data_ref().is_none_or(Bytes::is_empty),
            Poll::Ready(None | Some(Err(_))) => false,
        };
        // Buffered bodies need no timer. Empty frames cannot renew a wait.
        if waiting && self.timer.is_none() {
            self.timer = Some(Box::pin(sleep(self.limit)));
        }
        if let Some(timer) = &mut self.timer {
            if Instant::now() >= timer.deadline() || timer.as_mut().poll(cx).is_ready() {
                self.expired.store(true, Ordering::Relaxed);
                return Poll::Ready(Some(Err(axum::Error::new("request body idle timeout"))));
            }
        }
        if !waiting {
            self.timer = None;
        }
        frame
    }

    fn is_end_stream(&self) -> bool {
        self.expired.load(Ordering::Relaxed) || self.inner.is_end_stream()
    }

    fn size_hint(&self) -> SizeHint {
        self.inner.size_hint()
    }
}

#[cfg(test)]
mod tests {
    use axum::http::Request as HttpRequest;
    use axum::middleware::from_fn;
    use axum::routing::post;
    use axum::Router;
    use tower::ServiceExt;

    use super::*;

    #[tokio::test]
    async fn body_idle_limit_cannot_interrupt_a_write_after_extraction() {
        let limit = Duration::from_millis(10);
        let app = Router::new()
            .route(
                "/command",
                post(|_: Bytes| async {
                    sleep(Duration::from_millis(40)).await;
                    StatusCode::CREATED
                }),
            )
            .route_layer(from_fn(move |request: Request, next: Next| {
                run_with_limit(request, next, limit)
            }));
        let request = HttpRequest::post("/command")
            .body(Body::from("{}"))
            .unwrap();
        let response = app.oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
    }

    #[tokio::test]
    async fn empty_frames_do_not_renew_the_idle_limit() {
        struct EmptyFrames;

        impl HttpBody for EmptyFrames {
            type Data = Bytes;
            type Error = std::convert::Infallible;

            fn poll_frame(
                self: Pin<&mut Self>,
                _: &mut Context<'_>,
            ) -> Poll<Option<Result<Frame<Bytes>, Self::Error>>> {
                Poll::Ready(Some(Ok(Frame::data(Bytes::new()))))
            }
        }

        let mut body = IdleBody {
            inner: Body::new(EmptyFrames),
            limit: BODY_IDLE_LIMIT,
            timer: None,
            expired: Arc::new(AtomicBool::new(false)),
        };
        let next = |cx: &mut Context<'_>, body: &mut IdleBody| Pin::new(body).poll_frame(cx);
        let first = std::future::poll_fn(|cx| next(cx, &mut body)).await;
        assert!(matches!(first, Some(Ok(_))));
        let deadline = body.timer.as_ref().unwrap().deadline();
        let second = std::future::poll_fn(|cx| next(cx, &mut body)).await;
        assert!(matches!(second, Some(Ok(_))));
        assert_eq!(body.timer.as_ref().unwrap().deadline(), deadline);
        body.timer.as_mut().unwrap().as_mut().reset(Instant::now());
        let last = std::future::poll_fn(|cx| next(cx, &mut body)).await;
        assert!(matches!(last, Some(Err(_))));
        assert!(body.expired.load(Ordering::Relaxed));
    }
}
