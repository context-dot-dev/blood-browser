// Let Windows resolve a missing root through its own automatic root update policy.
// Never follow AIA URLs supplied by a peer. No peer certificate is installed or trusted here.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wincrypt.h>

int blood_windows_chain(const unsigned char *der, size_t size) {
    if (!size || size > 65536) return 0;
    PCCERT_CONTEXT cert = CertCreateCertificateContext(X509_ASN_ENCODING, der, (DWORD)size);
    if (!cert) return 0;
    CERT_CHAIN_PARA opts = {0};
    opts.cbSize = sizeof(opts);
    PCCERT_CHAIN_CONTEXT chain = NULL;
    int ok = 0;
    if (CertGetCertificateChain(NULL, cert, NULL, NULL, &opts, CERT_CHAIN_DISABLE_AIA, NULL, &chain)) {
        ok = chain->TrustStatus.dwErrorStatus == CERT_TRUST_NO_ERROR;
        CertFreeCertificateChain(chain);
    }
    CertFreeCertificateContext(cert);
    return ok;
}
