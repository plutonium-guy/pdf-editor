use pdfium_render::prelude::{PdfiumError, PdfiumInternalError};

/// Errors surfaced to the UI. `code()` is the stable string the TypeScript side matches on.
#[derive(Debug, thiserror::Error)]
pub enum CoreError {
    #[error("file is larger than the 200 MB limit")]
    TooLarge,
    #[error("this PDF is password-protected")]
    PasswordRequired,
    #[error("wrong password")]
    WrongPassword,
    #[error("not a valid PDF")]
    Corrupt,
    #[error("page {0} does not exist")]
    PageOutOfRange(u32),
    #[error("{0}")]
    Invalid(String),
    #[error("pdfium: {0}")]
    Pdfium(String),
    /// The font can't show these characters (in order, unique).
    #[error("the font has no {0}")]
    MissingGlyphs(String),
    /// The edit would have moved other text on the page (so it wasn't made).
    /// Number of other lines that would move.
    #[error("{0}")]
    LayoutChanged(u32),
}

impl CoreError {
    pub fn code(&self) -> &'static str {
        match self {
            CoreError::TooLarge => "too_large",
            CoreError::PasswordRequired => "password_required",
            CoreError::WrongPassword => "wrong_password",
            CoreError::Corrupt => "corrupt",
            CoreError::PageOutOfRange(_) => "page_out_of_range",
            CoreError::Invalid(_) => "invalid",
            CoreError::Pdfium(_) => "pdfium",
            CoreError::MissingGlyphs(_) => "missing_glyphs",
            CoreError::LayoutChanged(_) => "layout_changed",
        }
    }

    /// Maps a document-load failure; `had_password` distinguishes "required" from "wrong".
    pub(crate) fn from_load(e: PdfiumError, had_password: bool) -> Self {
        match e {
            PdfiumError::PdfiumLibraryInternalError(PdfiumInternalError::PasswordError) => {
                if had_password { CoreError::WrongPassword } else { CoreError::PasswordRequired }
            }
            PdfiumError::PdfiumLibraryInternalError(
                PdfiumInternalError::FormatError | PdfiumInternalError::FileError,
            ) => CoreError::Corrupt,
            other => CoreError::Pdfium(other.to_string()),
        }
    }
}

impl From<PdfiumError> for CoreError {
    fn from(e: PdfiumError) -> Self {
        CoreError::Pdfium(e.to_string())
    }
}
