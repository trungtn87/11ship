import Foundation

enum CaobangPackage {
    private static let folderName = "caobang"
    private static let manifestName = "manifest.json"

    static let root: URL? = {
        for bundle in candidateBundles() {
            guard let resources = bundle.resourceURL else { continue }
            let dir = resources.appendingPathComponent(folderName, isDirectory: true)
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(manifestName).path) { return dir }
        }
        return nil
    }()

    private static func candidateBundles() -> [Bundle] {
        var seen = Set<String>()
        var out: [Bundle] = []
        for bundle in [Bundle(for: OfflineMap.self), Bundle.main] + Bundle.allFrameworks + Bundle.allBundles where seen.insert(bundle.bundlePath).inserted {
            out.append(bundle)
        }
        return out
    }
}
