use axum::body::Bytes;
use axum::http::header::{CACHE_CONTROL, CONTENT_LENGTH, CONTENT_TYPE, ETAG, IF_NONE_MATCH, VARY};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use utoipa::ToSchema;

use crate::error::ApiError;

/// A clone shares both allocations. Deliberately omit Debug because the body can contain PHI.
#[derive(Clone)]
pub struct CachedJsonBytes {
    body: Bytes,
    etag: HeaderValue,
}

impl CachedJsonBytes {
    pub fn new<T: Serialize>(value: &T) -> Result<Self, ApiError> {
        let body = Bytes::from(serde_json::to_vec(value).map_err(|_| ApiError {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "response_serialization_failed",
            message: "The response could not be prepared.",
            details: json!({}),
        })?);
        let tag = format!("W/\"{:.16x}\"", Sha256::digest(&body));
        let etag = HeaderValue::from_maybe_shared(Bytes::from(tag))
            .expect("a quoted hexadecimal digest is a valid header");
        Ok(Self { body, etag })
    }

    /// GET only. Call after all current access checks, including on cache hits.
    pub fn into_response_for(self, headers: &HeaderMap) -> Response {
        let mut response = if if_none_match(headers, &self.etag) {
            // Axum would otherwise infer Content-Length: 0 from the empty body.
            // On a 304 this field describes the corresponding 200 (RFC 9110 §8.6).
            let mut response = StatusCode::NOT_MODIFIED.into_response();
            response
                .headers_mut()
                .insert(CONTENT_LENGTH, self.body.len().into());
            response
        } else {
            json_response(self.body)
        };
        let headers = response.headers_mut();
        headers.insert(ETAG, self.etag);
        headers.insert(CACHE_CONTROL, HeaderValue::from_static("private, no-cache"));
        headers.insert(
            VARY,
            HeaderValue::from_static("Authorization, Accept-Encoding"),
        );
        response
    }

    /// POST searches share the list services but never negotiate a cached representation.
    pub fn into_uncached_response(self) -> Response {
        let mut response = json_response(self.body);
        let headers = response.headers_mut();
        headers.insert(
            CACHE_CONTROL,
            HeaderValue::from_static("private, no-cache, no-store"),
        );
        headers.insert(
            VARY,
            HeaderValue::from_static("Authorization, Accept-Encoding"),
        );
        response
    }
}

fn json_response(body: Bytes) -> Response {
    ([(CONTENT_TYPE, "application/json")], body).into_response()
}

// RFC 9110 §§8.8.3, 13.1.2. Match opaque bytes regardless of strength.
// Commas are valid inside opaque tags. Ignore a malformed condition as a whole.
fn if_none_match(headers: &HeaderMap, etag: &HeaderValue) -> bool {
    let values = headers.get_all(IF_NONE_MATCH);
    let target = etag
        .as_bytes()
        .strip_prefix(b"W/")
        .unwrap_or(etag.as_bytes());
    let mut matched = false;
    for value in &values {
        let mut field = value.as_bytes().trim_ascii();
        if field == b"*" {
            return values.iter().count() == 1;
        }
        while !field.is_empty() {
            if let Some(rest) = field.strip_prefix(b",") {
                field = rest.trim_ascii_start();
                continue;
            }
            let tag = field.strip_prefix(b"W/").unwrap_or(field);
            let Some(opaque) = tag.strip_prefix(b"\"") else {
                return false;
            };
            let Some(end) = opaque.iter().position(|&b| b == b'"') else {
                return false;
            };
            if opaque[..end].iter().any(|&b| b <= b' ' || b == 0x7f) {
                return false;
            }
            matched |= &tag[..end + 2] == target;
            field = opaque[end + 1..].trim_ascii_start();
            if !field.is_empty() && !field.starts_with(b",") {
                return false;
            }
        }
    }
    matched
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct ObjectResponse<T> {
    pub data: T,
    pub meta: Value,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct ListResponse<T> {
    pub data: Vec<T>,
    pub page: PageInfo,
    pub meta: Value,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct PageInfo {
    pub next_cursor: Option<String>,
    pub has_next: bool,
    pub limit: u8,
}

pub fn object<T>(data: T) -> ObjectResponse<T> {
    ObjectResponse {
        data,
        meta: json!({}),
    }
}

pub fn list<T>(data: Vec<T>, page: PageInfo) -> ListResponse<T> {
    ListResponse {
        data,
        page,
        meta: json!({}),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;

    #[tokio::test]
    async fn cached_json_shares_bytes_and_retains_private_headers_on_validation() {
        let cached = CachedJsonBytes::new(&json!({"data": 42})).unwrap();
        let original = cached.body.clone();
        let mut headers = HeaderMap::new();
        let full = cached.clone().into_response_for(&headers);
        assert_eq!(full.status(), StatusCode::OK);
        assert_eq!(full.headers()[CONTENT_TYPE], "application/json");
        assert_eq!(full.headers()[ETAG], r#"W/"c8e7ca3c6d5e5992""#);
        headers.insert(IF_NONE_MATCH, full.headers()[ETAG].clone());
        let validated = cached.into_response_for(&headers);
        for response in [&full, &validated] {
            assert_eq!(response.headers()[CACHE_CONTROL], "private, no-cache");
            assert_eq!(response.headers()[VARY], "Authorization, Accept-Encoding");
            assert_eq!(response.headers()[ETAG], headers[IF_NONE_MATCH]);
        }
        let body = to_bytes(full.into_body(), 100).await.unwrap();
        assert_eq!(body, r#"{"data":42}"#);
        assert_eq!(body.as_ptr(), original.as_ptr());
        assert_eq!(validated.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(validated.headers()[CONTENT_LENGTH], body.len().to_string());
        assert!(to_bytes(validated.into_body(), 0).await.unwrap().is_empty());
    }

    #[test]
    fn weak_match_understands_quoted_commas_repeated_fields_and_wildcard() {
        let tag = HeaderValue::from_static("W/\"abc\"");
        for candidate in ["*", " \"abc\" ", "W/\"abc\"", ", \"a,b\",\tW/\"abc\","] {
            let mut headers = HeaderMap::new();
            headers.insert(IF_NONE_MATCH, candidate.parse().unwrap());
            assert!(if_none_match(&headers, &tag));
        }
        let mut headers = HeaderMap::new();
        headers.append(IF_NONE_MATCH, HeaderValue::from_static("\"other\""));
        headers.append(IF_NONE_MATCH, HeaderValue::from_static("\"abc\""));
        assert!(if_none_match(&headers, &tag));
        headers.append(IF_NONE_MATCH, HeaderValue::from_static("*"));
        assert!(!if_none_match(&headers, &tag));
    }

    #[test]
    fn nonmatching_or_malformed_conditions_require_a_full_response() {
        let tag = HeaderValue::from_static("W/\"abc\"");
        for candidate in [
            "",
            "abc",
            "\"ABC\"",
            "\"abc,\"",
            "w/\"abc\"",
            "W/ \"abc\"",
            "\"abc",
            "\"abc\" junk",
            "\"abc\", *",
            "*, \"abc\"",
            "\"a b\", \"abc\"",
        ] {
            let mut headers = HeaderMap::new();
            headers.insert(IF_NONE_MATCH, candidate.parse().unwrap());
            assert!(!if_none_match(&headers, &tag));
        }
    }

    #[test]
    fn post_search_has_no_validator() {
        let response = CachedJsonBytes::new(&json!({}))
            .unwrap()
            .into_uncached_response();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[CONTENT_TYPE], "application/json");
        assert_eq!(
            response.headers()[CACHE_CONTROL],
            "private, no-cache, no-store"
        );
        assert!(!response.headers().contains_key(ETAG));
    }
}
