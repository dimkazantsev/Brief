#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    brief_auth::serve_standalone().await
}
