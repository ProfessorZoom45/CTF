from waitress import serve

from ctf_accounts.wsgi import application


if __name__ == "__main__":
    serve(
        application,
        host="127.0.0.1",
        port=8788,
        threads=2,
        trusted_proxy="127.0.0.1",
        trusted_proxy_count=1,
        trusted_proxy_headers={"x-forwarded-for", "x-forwarded-proto"},
        max_request_body_size=32 * 1024,
    )
