.intel_syntax noprefix
# esi: checked flat Latin-1 text cell. With FIND, eax is a second
# such cell; return its index or -1. Otherwise eax is the checked
# RegExp; return the packed start/end for rx_statics_lazy or zero
# (the literal-text seal guarantees a nonempty pattern). The caller
# commits the statics from the original argument slot on success.
# Carry: not done, nothing changed. Clobber rax, rsi, r10, r11.
# At entry +40/+48 are the Latin pool and length. Six saves for
# FIND, seven for RegExp (the latter needs the case-folding bit).
push rbx
.ifdef FIND
.set latin,88
.else
.set latin,96
push rbp
.endif
push rcx
push rdx
push r12
push r13
push r15
.ifndef FIND
# Hidden slot 2 is the seal: bit 44 for plain text, bit 45 when letters match in both cases.
mov rbp,[rdx+rax*8+32]
bt rbp,44
jnc no
mov eax,[rdx+rax*8+16]
# Unlike FIND the needle comes from the object, not a checked slot.
cmp rax,rcx
jae no
test BYTE PTR [rdx+rax*8+5],3
jnz no
.endif
mov r12d,[rdx+rsi*8]
cmp r12d,4096
ja no
mov ebx,[rdx+rsi*8+8]
mov r13d,[rdx+rax*8]
.ifdef FIND
# A text finds the empty one at once.
test r13d,r13d
jz no
cmp r13d,256
ja no
.endif
mov eax,[rdx+rax*8+8]
mov r15d,r12d
sub r15d,r13d
jb absent
# Blocks of 16 bytes are read, the last one so that it ends with the text.
lea r10,[rbx+r12]
cmp r10,16
jb no
cmp r10,[rsp+latin+8]
ja no
add rbx,[rsp+latin]
add rax,[rsp+latin]
# The first character in 16 bytes, and the bit that tells its cases apart.
movzx ecx,BYTE PTR [rax]
.ifndef FIND
pxor xmm2,xmm2
shr rbp,40
and ebp,32
jz plain
mov edx,ecx
or edx,32
lea r11d,[rdx-97]
cmp r11d,26
jae plain
mov ecx,edx
# Broadcast the fold mask only for ASCII letters under /i.
mov r11d,0x20202020
movd xmm2,r11d
pshufd xmm2,xmm2,0
plain:
.endif
imul ecx,ecx,0x01010101
movd xmm1,ecx
pshufd xmm1,xmm1,0
xor r10d,r10d
block:
lea rcx,[r10+16]
cmp rcx,r12
ja last
movdqu xmm0,[rbx+r10]
.ifndef FIND
por xmm0,xmm2
.endif
pcmpeqb xmm0,xmm1
pmovmskb esi,xmm0
jmp look
last:
movdqu xmm0,[rbx+r12-16]
.ifndef FIND
por xmm0,xmm2
.endif
pcmpeqb xmm0,xmm1
pmovmskb esi,xmm0
sub ecx,r12d
shr esi,cl
look:
test esi,esi
jz next
candidate:
bsf r11d,esi
add r11d,r10d
cmp r11d,r15d
ja absent
# Every place that is looked at costs a unit of fuel.
cmp r8d,1
jbe no
dec r8d
lea rdx,[rbx+r11]
mov ecx,1
compare:
cmp ecx,r13d
jae found
movzx r11d,BYTE PTR [rax+rcx]
.ifdef FIND
cmp r11b,BYTE PTR [rdx+rcx]
jne differs
.else
xor r11b,BYTE PTR [rdx+rcx]
jz same
cmp r11d,ebp
jne differs
movzx r11d,BYTE PTR [rax+rcx]
or r11d,32
sub r11d,97
cmp r11d,26
jae differs
same:
.endif
inc ecx
jmp compare
differs:
lea ecx,[rsi-1]
and esi,ecx
jnz candidate
next:
add r10d,16
cmp r10d,r15d
jbe block
absent:
.ifdef FIND
or eax,-1
.else
xor eax,eax
.endif
jmp leave
no:
stc
jmp leave
found:
# Recover the position only on success; no save per candidate.
sub rdx,rbx
mov eax,edx
.ifdef FIND
test eax,eax
.else
shl rax,24
lea ecx,[rdx+r13]
or rax,rcx
.endif
leave:
pop r15
pop r13
pop r12
pop rdx
pop rcx
.ifndef FIND
pop rbp
.endif
pop rbx
ret
