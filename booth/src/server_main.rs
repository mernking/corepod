#[tokio::main]
async fn main() {
    server::run().await;
}

mod server;
