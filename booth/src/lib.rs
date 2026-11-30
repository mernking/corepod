pub mod proto;
pub mod wav;

#[cfg(target_arch = "wasm32")]
mod link;
#[cfg(target_arch = "wasm32")]
mod studio;

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen(start)]
pub fn bootstrap() {
    console_error_panic_hook::set_once();
    studio::boot();
}
