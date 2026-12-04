import SwiftUI

/// The product site's palette (apps/web/src/app.css), converted from OKLCH to sRGB. The app is always
/// dark, like the site. `.paper` (the launch screen's colour) and `.accent` come from the asset catalog.
extension Color {
    static let surface = Color(red: 28 / 255, green: 28 / 255, blue: 35 / 255)
    static let text = Color(red: 230 / 255, green: 228 / 255, blue: 223 / 255)
    static let muted = Color.text.opacity(0.66)
    static let onAccent = Color(red: 4 / 255, green: 18 / 255, blue: 35 / 255)
}

extension Font {
    /// FalseType, twelve font pixels to the em, scaled with the reader's text size from `style`.
    static func pixel(_ size: CGFloat, relativeTo style: Font.TextStyle) -> Font {
        .custom("FalseType", size: size, relativeTo: style)
    }
}

/// A rectangle with stair-stepped corners, cut as the site's `--pixel-corners-*` polygons cut theirs
/// (packages/ui/src/pixel-grid.css).
struct PixelCorners: Shape {
    /// The top-left corner's outline from the left edge to the top edge, in UI pixels.
    let profile: [CGPoint]

    /// One UI pixel: two font pixels of 18pt type, as on the site.
    private let unit: CGFloat = 3

    /// Controls: one UI pixel off each corner.
    static let small = PixelCorners(profile: [CGPoint(x: 0, y: 1), CGPoint(x: 1, y: 1), CGPoint(x: 1, y: 0)])

    /// Cards: a two-step stair.
    static let large = PixelCorners(profile: [
        CGPoint(x: 0, y: 3), CGPoint(x: 1, y: 3), CGPoint(x: 1, y: 1), CGPoint(x: 3, y: 1), CGPoint(x: 3, y: 0),
    ])

    func path(in rect: CGRect) -> Path {
        let corner = profile.map { CGPoint(x: $0.x * unit, y: $0.y * unit) }
        let (w, h) = (rect.width, rect.height)
        let points =
            corner
            + corner.reversed().map { CGPoint(x: w - $0.x, y: $0.y) }
            + corner.map { CGPoint(x: w - $0.x, y: h - $0.y) }
            + corner.reversed().map { CGPoint(x: $0.x, y: h - $0.y) }
        var path = Path()
        path.addLines(points.map { CGPoint(x: rect.minX + $0.x, y: rect.minY + $0.y) })
        path.closeSubpath()
        return path
    }
}

/// The site's primary button: Wplace blue, stair-cornered.
struct PixelButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.pixel(18, relativeTo: .body))
            .foregroundStyle(Color.onAccent)
            .frame(maxWidth: .infinity, minHeight: 48)
            .padding(.horizontal, 18)
            .background(Color.accent.opacity(configuration.isPressed ? 0.8 : 1))
            .clipShape(PixelCorners.small)
            .contentShape(PixelCorners.small)
    }
}
